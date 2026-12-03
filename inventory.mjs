export function createInventory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kit_inventory (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1), remaining INTEGER NOT NULL CHECK(remaining >= 0)
    );
    INSERT OR IGNORE INTO kit_inventory VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS kit_holds (
      attempt TEXT PRIMARY KEY, quantity INTEGER NOT NULL, expires INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'reserved', session_id TEXT UNIQUE, session_url TEXT
    );
  `);
  const readStock = db.prepare('SELECT remaining FROM kit_inventory');
  const readHeld = db.prepare("SELECT coalesce(sum(quantity), 0) AS held FROM kit_holds WHERE state = 'reserved'");
  const readHold = db.prepare('SELECT * FROM kit_holds WHERE attempt = ?');
  const writeStock = db.prepare('UPDATE kit_inventory SET remaining = ? WHERE singleton = 1');
  const makeHold = db.prepare('INSERT INTO kit_holds (attempt, quantity, expires) VALUES (?, ?, ?)');
  const linkHold = db.prepare("UPDATE kit_holds SET session_id = coalesce(session_id, ?), session_url = CASE WHEN state = 'reserved' THEN ? ELSE NULL END WHERE attempt = ? AND (session_id IS NULL OR session_id = ?)");
  const settleHold = db.prepare("UPDATE kit_holds SET state = ?, session_id = ?, session_url = NULL WHERE attempt = ?");

  function atomic(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function summary() {
    const remaining = readStock.get().remaining;
    const held = readHeld.get().held;
    return { remaining, held, available: remaining - held };
  }

  return {
    summary,
    setStock(remaining) {
      return atomic(() => {
        if (!Number.isSafeInteger(remaining) || remaining < summary().held || remaining > 100000) return false;
        writeStock.run(remaining);
        return true;
      });
    },
    reserve(attempt, quantity, now = Math.floor(Date.now() / 1000)) {
      return atomic(() => {
        const existing = readHold.get(attempt);
        if (existing) {
          const deadline = existing.session_url ? existing.expires : existing.expires - 30 * 60;
          return existing.state === 'reserved' && existing.quantity === quantity && deadline > now ? existing : null;
        }
        if (summary().available < quantity) return null;
        makeHold.run(attempt, quantity, now + 35 * 60);
        return { ...readHold.get(attempt), fresh: true };
      });
    },
    link(attempt, session, url) {
      if (!linkHold.run(session, url, attempt, session).changes) throw new Error('Checkout reservation could not be matched.');
    },
    releaseFailed(attempt) {
      db.prepare("UPDATE kit_holds SET state = 'released' WHERE attempt = ? AND state = 'reserved' AND session_id IS NULL").run(attempt);
    },
    expire(attempt, session) {
      atomic(() => {
        const hold = readHold.get(attempt);
        if (!hold || hold.state !== 'reserved' || (hold.session_id && hold.session_id !== session)) return;
        settleHold.run('released', session, attempt);
      });
    },
    complete(attempt, session, quantity, recordOrder) {
      return atomic(() => {
        const hold = readHold.get(attempt);
        if (!hold || hold.quantity !== quantity || (hold.session_id && hold.session_id !== session)) return false;
        if (hold.state === 'paid') return true;
        if (hold.state !== 'reserved') return false;
        recordOrder();
        writeStock.run(readStock.get().remaining - quantity);
        settleHold.run('paid', session, attempt);
        return true;
      });
    },
  };
}

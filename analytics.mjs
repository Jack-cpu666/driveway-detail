const visitPattern = /^[a-f0-9-]{36}$/i;

export function createAnalytics(db, mode) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS funnel_visits (
      mode TEXT NOT NULL, visit TEXT NOT NULL, source TEXT NOT NULL,
      campaign TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (mode, visit)
    );
    CREATE TABLE IF NOT EXISTS funnel_events (
      mode TEXT NOT NULL, visit TEXT NOT NULL, step TEXT NOT NULL,
      PRIMARY KEY (mode, visit, step)
    );
  `);
  const addVisit = db.prepare('INSERT OR IGNORE INTO funnel_visits(mode, visit, source, campaign) VALUES (?, ?, ?, ?)');
  const addEvent = db.prepare('INSERT OR IGNORE INTO funnel_events VALUES (?, ?, ?)');
  const hasVisit = db.prepare('SELECT 1 FROM funnel_visits WHERE mode = ? AND visit = ?');
  const safeTag = value => typeof value === 'string' && /^[a-z0-9_-]{1,60}$/i.test(value) ? value.toLowerCase() : '';
  return {
    track(visit, step, source, campaign) {
      if (typeof visit !== 'string' || !visitPattern.test(visit)) return;
      if (step === 'view') addVisit.run(mode, visit, safeTag(source) || 'direct', safeTag(campaign));
      if (hasVisit.get(mode, visit)) addEvent.run(mode, visit, step);
    },
    report(days) {
      const window = `-${days} days`;
      const headline = db.prepare(`SELECT step, count(*) AS count
        FROM funnel_events JOIN funnel_visits USING (mode, visit)
        WHERE mode = ? AND created_at >= datetime('now', ?) GROUP BY step`).all(mode, window);
      const campaigns = db.prepare(`SELECT source, campaign, count(DISTINCT visit) AS visits,
        count(CASE WHEN step = 'checkout' THEN 1 END) AS checkouts,
        count(CASE WHEN step = 'purchase' THEN 1 END) AS purchases
        FROM funnel_events JOIN funnel_visits USING (mode, visit)
        WHERE mode = ? AND created_at >= datetime('now', ?)
        GROUP BY source, campaign ORDER BY purchases DESC, visits DESC, source, campaign LIMIT 20`).all(mode, window);
      return { days, steps: Object.fromEntries(headline.map(({ step, count }) => [step, count])), campaigns };
    },
  };
}


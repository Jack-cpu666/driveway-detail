# Driveway Detail

A standalone U.S. storefront for one 25-piece detailing kit. Express serves the store and the admin UI. SQLite stores orders, admin sessions, and the checkout switch. Stripe Checkout collects the shipping address and payment, and signed webhooks record paid orders.

## Local preview

Use Node 24 or later. Run npm ci, then npm start. Open http://127.0.0.1:4173 for the store and /admin for order management. The ignored .env file provides per-environment credentials. Use .env.example as the configuration reference. Preview checkout creates a demo record without taking a payment or collecting an address.

The local preview shows the exact gray MateAuto 25-piece kit, [Walmart item 16294008517](https://www.walmart.com/ip/16294008517). The listing photos are sourced from that product page. Use your own photos of the purchased kits or obtain permission for commercial use before publishing. preview-images is ignored by Git. Approved production photos belong in public/product and must depict the exact product. Product claims, shipping windows, and kit contents should match the fulfillment quote and sample.

## Stripe test and live setup

- Set STORE_MODE to test and use a dedicated test key, webhook signing secret, and database. Stripe CLI can forward checkout.session.completed, checkout.session.async_payment_succeeded, and checkout.session.expired to /api/stripe/webhook. Validate a test card checkout end to end.
- Configure a new webhook endpoint for this store and enable Stripe payment receipts in the appropriate account. Use Stripe Dashboard to issue refunds, and reconcile them separately from the site’s gross order totals. The first live deployment starts with checkout paused. Open checkout in the admin only after stock and payments are verified. A checkout pause stops new sessions, while existing Stripe sessions can finish.
- Fulfillment is manual from your own stock. Confirm your on-hand quantity before opening checkout, pack each paid order, buy a shipping label, and record the carrier and tracking in the admin panel. Send the tracking to the customer. Enter the unsold stock count in Admin before opening checkout. Active Stripe sessions hold kits until payment or a signed expiry event. Review Stripe logs if a network failure left a hold without a reported session. The admin does not purchase labels or issue Stripe refunds.
- Supply your legal merchant identity, support address, product SKU, confirmed box contents, authorized product photos, final unit price, shipping charge, dispatch window, and return window. Review the policies for your actual operation. Confirm your tax settings and configure Stripe Tax where applicable.
- On Render, use a Node web service with npm ci and npm start, set HOST=0.0.0.0, set PUBLIC_URL to the deployed HTTPS origin, and mount a persistent disk. Mount the disk at /var/data and set DATABASE_PATH=/var/data/driveway.sqlite. For a different mount, set PERSISTENT_DISK_MOUNT to its absolute path. On Render, live startup verifies the configured mount and database parent exist. Run a single service instance with scheduled disk/database backups. Use /health for the health check.
- In live mode use a new admin password of at least 16 characters. Configure secrets in Render for this service. Keep the credentials and database used by other stores separate.
- Before accepting payments, test purchases, duplicate webhook delivery, tracked fulfillment, support, and refunds. Use supplier evidence before making any product-origin claim.



## Render staging

To deploy the store before taking payments, configure a separate Render Node web service using a connected Git repository. Set STORE_MODE=staging, PUBLIC_URL to the assigned HTTPS origin, and HOST=0.0.0.0. Use npm ci for build, npm start to run, and /health as the health path. Staging checkout is disabled by the server. Approved product images go in public/product. Switch to live only after adding Stripe credentials, verified product and merchant settings, and persistent order storage.

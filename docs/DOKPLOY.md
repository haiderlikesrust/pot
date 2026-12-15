# Deploy potluck.lat on Dokploy (zero-downtime updates)

> The product is now called **loudr** and its main domain is `loudr.online` (it was Banter on `usebanter.lol` before that). The older domain (`potluck.lat`), the Dokploy application (`potluck`) and the volume (`potluck-data`) keep their original names, so nothing on the server has to be recreated. Both domains are added under **Domains**; a chat connection is accepted from any origin listed in `APP_ORIGIN` (comma-separated) and from the domain the page itself was served on.

The app is one Docker image (the [`Dockerfile`](../Dockerfile) at the repo root): a Node server that serves the site, runs the chat over WebSocket and sends the payouts. Dokploy runs it with one volume:

| Dokploy piece | What it is | Holds |
|---|---|---|
| **Application** `potluck` | This repository, built from the `Dockerfile` and run as a Docker Swarm service. Traefik sends `potluck.lat` to it on port 3000. | The treasury key, at runtime only |
| **Volume** `potluck-data` at `/data` | A named Docker volume | Every pot, the withdrawal log and the reports (`live.json`, or `demo.json` in demo mode) |

There is no separate database. The pots are a file on the volume, so **the volume is the thing to back up**.

## Why an Application and not a Compose service

On every deploy, a Dokploy **Docker Compose** service stops the old server and only then starts the new one, so the site is down for the restart.

A Dokploy **Application** runs as a Swarm service instead. Swarm can start the new version first and stop the old one only after the new one is healthy. That is what the settings below turn on.

### What happens on an update

1. **Build.** Dokploy builds the new image on the server while the old version keeps serving. If the build fails, nothing changes.
2. **Standby.** The new container starts. Only one server may own the pots (a lock file on the volume), so it waits as a **standby**. It already serves the page and accepts chat connections, and its health check counts as healthy.
3. **Hand-over.** Swarm stops the old container. The old server waits for a withdrawal in flight (8 seconds at most), saves, releases the lock and closes its connections. The standby takes the lock within a quarter of a second, loads the pots and answers everyone who was waiting.
4. **Open pages keep working.** Browsers reconnect by themselves in under a second. Pots carry over, and anyone who was searching rejoins the queue automatically. A chat that was in progress ends with a note that loudr just updated, because the two people were connected through the old server; they tap **Find someone new**.
5. **Rollback.** If the new version doesn't become healthy within a minute, Swarm puts the previous one back.

Money is safe across the hand-over regardless. SOL leaves a pot before the transfer is sent and the transfer's signature is saved first, so the new server looks up anything still open on-chain and either completes or refunds it.

## Set up

1. **Push the code.** Put this folder in a GitHub repository (private is fine).
2. **Application.**
   - In your Dokploy project, choose **Create Service → Application** and name it `potluck`.
   - In **General**, set the provider to GitHub, pick the repository and its branch. A Git URL with a deploy key also works.
   - Set **Build Type** to **Dockerfile**, **Dockerfile Path** to `Dockerfile` and **Docker Context Path** to `.`.
3. **Environment.**
   - Paste [`deploy/dokploy.env.example`](../deploy/dokploy.env.example). `APP_ORIGIN` is already `https://potluck.lat`.
   - For the first deploy, leave `TREASURY_SECRET_KEY` empty. That gives a public demo site with play SOL.
   - Add the key only when you are ready (see **Go live**). It is a runtime variable. Never put it in **Build-time Arguments**.
4. **Volume.** In **Advanced → Volumes**, add a **Volume Mount** with volume name `potluck-data` and mount path `/data`. Without it, every update starts with empty pots.
5. **Domain.**
   - At your DNS provider, add an `A` record for `potluck.lat` (and one for `www`) pointing at the VPS. If the DNS is on Cloudflare, set the records to **DNS only** (grey cloud): countries and the same-network rule use the visitor's real address.
   - In **Domains**, add `potluck.lat` with path `/`, container port **3000**, and HTTPS with Let's Encrypt.
   - For `www.potluck.lat`, add it the same way, then add a "www to non-www" redirect under **Advanced → Redirects**. The chat only accepts connections from `https://potluck.lat`.
6. **Zero-downtime settings.** In **Advanced → Cluster Settings**:
   - **Replicas:** leave it at `1`. Matching happens in the server's memory and only one server can own the pots. A second replica would sit in standby and the people sent to it would wait.
   - **Swarm Settings → Update Config:**
     ```json
     { "Parallelism": 1, "Delay": 0, "FailureAction": "rollback", "Monitor": 60000000000, "MaxFailureRatio": 0, "Order": "start-first" }
     ```
   - **Swarm Settings → Rollback Config:**
     ```json
     { "Parallelism": 1, "Delay": 0, "FailureAction": "pause", "Monitor": 60000000000, "MaxFailureRatio": 0, "Order": "start-first" }
     ```
   - **Health Check:** the same check that is built into the image. Paste it anyway, so the update never starts without one:
     ```json
     { "Test": ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"], "Interval": 5000000000, "Timeout": 3000000000, "StartPeriod": 30000000000, "Retries": 3 }
     ```
   - Durations in these fields are in nanoseconds (5000000000 = 5 s).
7. **Deploy.** Click **Deploy** and follow the build log. Then check `https://potluck.lat/api/health`. It should show `"ok": true`, `"state": "active"` and `"mode": "demo"`.
8. **Backups.** In the application's **Volume Backups** tab, add an S3 destination and a daily schedule for `potluck-data`. Run one restore test before going live. If your Dokploy version has no volume backups, copy `/data/live.json` off the server on a schedule instead.
9. **Optional:** turn on **Autodeploy** so every push deploys the same way.

## Check an update yourself

Leave this running while you click **Deploy**. It should print only `200`:

```bash
while true; do curl -s -o /dev/null -w '%{http_code} %{time_total}s\n' https://potluck.lat/api/health; sleep 0.5; done
```

The new container's log shows `[loudr] standby: waiting for the running server to hand over the data`, then `[loudr] active`. The old one's shows `[loudr] data handed over`.

## Go live

1. Create a new hot wallet for payouts. Don't reuse the creator wallet: this key sits on a server.
2. Set `TREASURY_SECRET_KEY`, `SOLANA_RPC_URL` (a paid RPC) and `PUMP_FUN_URL`, then redeploy. `/api/health` now shows `"mode": "live"`. Live pots start empty; demo pots are kept in a separate file and never become real.
3. Claim your pump.fun creator fees and send SOL to the hot wallet. The home page's **Reward pool** is that wallet's balance minus what is already promised to pots.
4. Start small. Send a little SOL, earn past the minimum on two devices on different networks, withdraw, and compare with the wallet on Solscan.

To stop paying out at any time, move the SOL out of the hot wallet: earning pauses when the pool is empty.

## Rules that keep updates seamless

- **Keep one replica.** A second one can't help: it would only wait in standby.
- **Never point two apps at `potluck-data`.** The lock file assumes every server on that volume is loudr.
- **Changing settings needs a redeploy.** Settings are read when the server starts, and the redeploy goes through the same hand-over.
- **Data changes must be additive.** Add fields; don't rename or remove ones the previous version reads. After a rollback, the previous version runs against the newer file.

## Local check of the image

With Docker running:

```sh
docker build -t potluck .
docker run --rm -p 3000:3000 -v potluck-data:/data potluck
```

Reference: [Dokploy zero downtime](https://docs.dokploy.com/docs/core/applications/zero-downtime), [Dokploy advanced settings](https://docs.dokploy.com/docs/core/applications/advanced).

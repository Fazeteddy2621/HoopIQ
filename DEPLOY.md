# Put HoopIQ online (HTTPS)

Online with `https://`, HoopIQ works anywhere: at the gym on cellular data, on every iPhone, iPad
and computer, and share links open for anyone you send them to. Offline game tracking on iPhone
and iPad also needs `https://`.

Pick **one** of the two options. Both use the files already in this repo.

| | Option A: Railway | Option B: your own server |
|---|---|---|
| Effort | Easiest. Clicks in a website, no commands | A few commands over SSH |
| Address | `https://<name>.up.railway.app` (or your own domain) | Your own domain, or a free `<ip>.sslip.io` name |
| HTTPS | Automatic | Automatic (Caddy + Let's Encrypt) |
| Good for | Trying it with your team | Lots of full-game video (cheaper disk) |

Both are paid services: check the current price on the provider's site before you start. If you
are under 18, have a parent or guardian create the account and add the payment method.

Before you invite anyone: anyone who has the address can create an account. They only ever see
their own teams. Your team's players, stats and videos are visible only to members of your team.

---

## Option A: Railway

1. Create an account at **railway.com** and sign in with GitHub.
2. **New Project → Deploy from GitHub repo →** choose **HoopIQ**. Railway finds the `Dockerfile`
   and `railway.json` and starts building. The first deploy fails because no database is linked yet.
   That's fine.
3. In the project, click **+ Create → Database → PostgreSQL**. Then again **+ Create → Database →
   Redis**.
4. Open the **HoopIQ** service → **Variables** → **Raw Editor**, paste this, and save:

   ```
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   REDIS_URL=${{Redis.REDIS_URL}}
   COOKIE_SECURE=true
   RAILWAY_RUN_UID=0
   ```

   (`RAILWAY_RUN_UID=0` lets the app write to the video volume, which Railway mounts as root.)
5. Add storage for videos: right-click the HoopIQ service (or press ⌘K / Ctrl+K) → **Add Volume**,
   mount path **`/data`**.
6. HoopIQ service → **Settings → Networking → Generate Domain**. You get an `https://…up.railway.app`
   address. (To use your own domain, add it there too and follow Railway's DNS instructions.)
7. Wait for the deploy to turn green (the health check is `/api/health`), open the address, create
   your account and team.

Updates: every push to `main` on GitHub redeploys automatically.

Video space: a Railway volume has a size limit that depends on your plan. For many full games, use
Cloudflare R2 or another S3-compatible bucket instead: set the `S3_*` variables from
[API_SETUP.md](API_SETUP.md) and `STORAGE_DRIVER=s3`.

---

## Option B: your own server (DigitalOcean, Hetzner, Linode, …)

1. Create a small Linux server (Ubuntu 24.04, 2 GB RAM or more, with enough disk for your videos).
2. Choose the address:
   - **Your own domain:** add a DNS **A record** (e.g. `hoopiq.yourdomain.com`) pointing at the
     server's IP address.
   - **No domain:** use the free name `<ip-with-dashes>.sslip.io`. For a server at `203.0.113.5`,
     that is `203-0-113-5.sslip.io`. It works with no setup.
3. Connect with SSH and run:

   ```bash
   curl -fsSL https://get.docker.com | sh
   git clone https://github.com/Fazeteddy2621/HoopIQ.git && cd HoopIQ
   printf 'DOMAIN=hoopiq.yourdomain.com\nPOSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 24)" > .env
   docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
   ```

   Put your own address in `DOMAIN=`. If the repo is private, `git clone` asks you to sign in:
   use a GitHub personal access token as the password.
4. Open `https://<your address>`. Caddy gets the certificate on the first visit, which can take a
   few seconds. Ports 80 and 443 must be open in the server's firewall.

Updates:

```bash
cd HoopIQ && git pull && docker compose -f docker-compose.yml -f docker-compose.https.yml up -d --build
```

Backup of the database (do this regularly and copy the file off the server):

```bash
docker compose exec db pg_dump -U hoopiq hoopiq > hoopiq-$(date +%F).sql
```

---

## After it's online

- On iPhone/iPad: open the address in Safari → **Share → Add to Home Screen**. Open it once while
  online; after that, game tracking keeps working without a connection and syncs when it's back.
- Share links now open for anyone you send them to (until they expire or you turn them off).
- If something goes wrong: Railway shows logs on the service's **Deployments** tab; on your own
  server run `docker compose logs app --tail 100`.

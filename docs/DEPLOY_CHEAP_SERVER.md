# Put the test app on a cheap always-on server

Goal: a link that keeps working when your laptop is off, for as long as you pay for the server.

What you get: the hospital app, backend and an empty PostgreSQL database on one small Linux server, with automatic HTTPS and a stable address. It uses `deploy/docker-compose.yml` (database + backend + web) and `deploy/docker-compose.tls.yml` (Caddy for HTTPS). It does **not** use `docker-compose.prod.yml`, which is a full high-availability setup (replica, backups, two backends, Redis) and is far too big for a cheap server.

What it does not include:
- **Your real data.** The database starts empty with one admin login. Do not copy patient data to a public server.
- **The AI features that need a model server** (`vllm`). Those parts will say they are unavailable. The deterministic medication safety check does not need it.
- A promise of 100% uptime. One small server, no backups unless you set them up (step 10).

Cost: roughly 4 to 10 USD a month depending on the provider (check the provider's current price page). Delete the server when the test ends and billing stops.

---

## 1. Rent the server

Any provider works. Pick one you can sign up for today. Common cheap ones: Hetzner Cloud, DigitalOcean, AWS Lightsail, Vultr. Oracle Cloud's "Always Free" tier costs nothing but is often out of capacity and stricter to sign up for.

Choose:
- **Image:** Ubuntu 24.04 LTS
- **Size:** 2 vCPU and 4 GB RAM (2 GB RAM can fail while building the web app; if you only have 2 GB, do step 2b)
- **Disk:** 40 GB or more
- **Login:** add your SSH key (or note the root password the provider emails you)
- **Region:** the one closest to the people testing

When it is created, note the **public IPv4 address**, for example `203.0.113.5`.

## 2. Log in and install Docker

From your laptop (PowerShell or any terminal):

```
ssh root@203.0.113.5
```

On the server:

```
apt-get update && apt-get -y upgrade
curl -fsSL https://get.docker.com | sh
docker --version && docker compose version
```

### 2b. Only if the server has 2 GB RAM: add swap so the build does not run out of memory

```
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
```

## 3. Open only the ports you need

```
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp
ufw --force enable
```

Also check the provider's own firewall (if it has one) allows 22, 80 and 443. The database and backend are never published; only the web server is.

## 4. Get the code onto the server

The repository is `https://github.com/gnanesh-md/ehms_hospai.git`. If it is private, create a read-only personal access token on GitHub (Settings, Developer settings, Fine-grained token, repository access: this repo only, permission: Contents read-only) and use it as the password.

```
cd /opt
git clone https://github.com/gnanesh-md/ehms_hospai.git ehms
cd ehms
```

The server builds whatever is on the branch you cloned. Anything you have not committed and pushed from your laptop is **not** on the server. Before you start, ask me to commit and push the latest work (the token-binding fix, the softer banner and the wipe-button timeout fix are not pushed yet).

## 5. Fill in the settings

```
cp deploy/.env.example deploy/.env
```

Generate three secrets and write them into `deploy/.env`:

```
echo "POSTGRES_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=')"
echo "SESSION_PEPPER=$(openssl rand -base64 48 | tr -d '/+=')"
echo "INITIAL_ADMIN_PASSWORD=$(openssl rand -base64 12 | tr -d '/+=')Aa1!"
```

Then edit the file (`nano deploy/.env`) and set the values. Also set:

- `DEMO_DOMAIN` (add this line): your IP with dashes plus `.sslip.io`. For `203.0.113.5` that is `203-0-113-5.sslip.io`. sslip.io is a free service that points that name at your IP, so you get a normal HTTPS address without buying a domain.
- `PUBLIC_APP_URL=https://203-0-113-5.sslip.io`

Write down the `INITIAL_ADMIN_PASSWORD`. It is the password for the user `admin`. Never commit `deploy/.env`.

## 6. Start it

```
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.tls.yml --env-file deploy/.env up -d --build
```

The first build takes about 5 to 15 minutes. Watch it with:

```
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.tls.yml --env-file deploy/.env ps
docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs -f backend
```

All four services (`db`, `backend`, `web`, `caddy`) should be running or healthy. Caddy asks Let's Encrypt for a certificate on its own the first time someone opens the address; this needs ports 80 and 443 open and can take a minute.

## 7. Load the medication safety knowledge (important)

The database starts without the SmartRx knowledge (the medicine catalogue, rules and interactions). Without it the medication safety check cannot run, and the new send gate then **blocks medicine sends** (investigations still go, and a doctor can send medicines with a written reason). Load it once:

```
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec backend python -m smartrx_pipeline.step2_ingest_db
```

It loads in one transaction and takes a few minutes. Only clinician-approved rules are active; most rules are still draft, so many combinations will correctly show no alert.

## 8. Check it works

Open `https://203-0-113-5.sslip.io` (your address) in a browser. You should see the login page. Sign in as `admin` with the `INITIAL_ADMIN_PASSWORD`, then change that password straight away. Create the doctor, pharmacy and other test users from the Administration screen.

From the server you can also check:

```
curl -s -o /dev/null -w "%{http_code}\n" https://203-0-113-5.sslip.io/
curl -s -o /dev/null -w "%{http_code}\n" https://203-0-113-5.sslip.io/hms-api/api/health
```

Both should print 200.

## 9. Updating it later

```
cd /opt/ehms && git pull
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.tls.yml --env-file deploy/.env up -d --build
```

## 10. Backups and stopping

A simple daily backup of the database (keeps 7 days):

```
mkdir -p /opt/backups
cat > /etc/cron.d/ehms-backup <<'EOF'
0 2 * * * root cd /opt/ehms && docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T db pg_dump -U hospai hospai | gzip > /opt/backups/hospai-$(date +\%F).sql.gz && find /opt/backups -name 'hospai-*.sql.gz' -mtime +7 -delete
EOF
```

Backups on the same server are lost if the server is deleted. For anything important, copy them elsewhere.

To stop paying: delete the server in the provider's console. To pause the app without deleting:

```
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.tls.yml --env-file deploy/.env down
```

(add `-v` only if you want to erase the database).

## Security notes

- Use fake or test patients only on this server. It is reachable by anyone with the address; login protects it, but treat it as a public test site.
- Change the `admin` password on first sign-in. Do not reuse the secrets from your laptop.
- Keep the server patched: `apt-get update && apt-get -y upgrade` now and then.
- The `/hms-api` path and the login page are the only things exposed. Postgres is not published.

## If something fails

| Symptom | Likely cause and fix |
|---|---|
| Browser shows a certificate error | Ports 80/443 closed at the provider's firewall, or `DEMO_DOMAIN` does not match your IP written with dashes. Check `docker compose ... logs caddy`. |
| Build stops with "Killed" | Out of memory. Add swap (step 2b) or use a 4 GB server. |
| Backend keeps restarting | `docker compose ... logs backend`. Usually a missing value in `deploy/.env`. |
| Medicines will not send, "safety check did not run" | The knowledge is not loaded (step 7). |
| Login says the service is unavailable | The backend is still starting; wait a minute and check `ps`. |

# Hosting Stock Terminal on Google Cloud (IPv6-Only + Tailscale + Google Drive Backups)

Run Stock Terminal 24/7 on a small Linux VM so your company database, daily 07:00 updates, earnings watch, and
ntfy phone alerts keep running even when your PC is off — and connect from both the **native desktop window**
(Settings > Data and accounts > **Cloud server**) and your **phone browser** over private **Tailscale HTTPS**.

## Target Setup (fits under \$10/month with Google AI Pro Cloud credits)

- **VM:** Google Cloud Compute Engine `e2-small` (2 shared vCPU, 2 GB RAM) + 2 GB Linux swap
- **Region:** `europe-west4` (Netherlands, low latency) — or `us-central1` (US, includes 30 GB Always Free HDD)
- **Disk:** 30 GB `pd-standard` (HDD) — holds OS + Python + ~10 GB `terminal.db` (grow to 50 GB anytime later)
- **Networking:** **IPv6-only** (External IPv4 = None, External IPv6 = Enabled → saves the \$3.65/mo GCP IPv4 fee)
- **Access:** Tailscale (`tailscale serve`) — private HTTPS URL reachable only from your logged-in devices; zero public ports open
- **Backups & Archives:** Your Google Drive (via `rclone`) for automated weekly SQLite snapshots and archived `data/raw/`

---

## 1. Claim Credits & Set a Budget Alert

1. Claim your **\$10/month Google Cloud credit** (Google AI Pro / Google Developer Program) in Google AI Studio
   or `https://me.developers.google.com/benefits` and link it to your GCP Billing account.
2. In **GCP Console → Billing → Budgets & alerts**, create alerts at **\$9/month** and **\$15/month**.
3. Run **on-demand** (no commitment) for 2–4 weeks on your free credits first. Only enable a **1-year CUD** for
   `e2-small` once you are happy with the VM size, region, and IPv6 setup.

---

## 2. Create the IPv6-Only VM in `europe-west4`

1. **Enable External IPv6 on the subnet:**
   - **VPC network → VPC networks → default → Subnets → `europe-west4` → Edit**
   - Set **IP stack type** to **IPv4 and IPv6 (dual-stack)** and **IPv6 access type** to **External**. Save.
2. **Create the VM (Compute Engine → VM instances → Create instance):**
   - **Name:** `stock-terminal`
   - **Region / Zone:** `europe-west4` / `europe-west4-a`
   - **Machine type:** `e2-small` (2 vCPU, 2 GB RAM)
   - **Boot disk:** Ubuntu 24.04 LTS Minimal, **30 GB Standard persistent disk (`pd-standard`)**
   - **Firewall:** Leave **Allow HTTP** and **Allow HTTPS** **unchecked** (no public web ports!)
   - **Advanced options → Networking → Network interfaces → `default`:**
     - **IP stack type:** IPv4 and IPv6 (dual-stack)
     - **External IPv4 address:** **None**
     - **External IPv6 address:** **Ephemeral** (free!)
3. Click **Create**, then connect using GCP's **SSH** button (Identity-Aware Proxy works without an external IPv4).

---

## 3. Base Linux Setup, Swap, Tailscale & IPv4 Bridge

Run on the VM:

```bash
# Timezone (so the 07:00 daily update matches your morning)
sudo timedatectl set-timezone Europe/Amsterdam

# 2 GB swap file so pandas / Screener never run out of RAM on 2 GB
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-swap.conf
sudo sysctl --system

# System packages
sudo apt-get update
sudo apt-get install -y python3.12 python3.12-venv git curl rclone sqlite3

# Install Tailscale (works natively over IPv6)
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

### Reaching IPv4-only services (`github.com` and `live.trading212.com`)

`data.sec.gov`, Yahoo Finance, `ntfy.sh`, `pypi.org`, Google Drive, and Tailscale all work natively over IPv6.
Only `github.com` and `live.trading212.com` are IPv4-only. To bridge them for \$0 without touching native IPv6:

- **Option A — Cloudflare WARP in proxy mode (recommended):**
  Install Cloudflare WARP (`cloudflare-warp`), register it (`warp-cli registration new`), switch to local SOCKS5
  proxy mode (`warp-cli mode proxy && warp-cli connect`), and route only IPv4-only tools (e.g. `git config --global http.proxy socks5h://127.0.0.1:40000`)
  — or configure split-tunneling so WARP never conflicts with Tailscale.
- **Option B — Public DNS64/NAT64:**
  Point systemd-resolved to a public NAT64 resolver (such as `nat64.net`) so IPv4-only hostnames resolve transparently
  over IPv6.
- **Fallback (10 seconds, zero reinstall):**
  If Trading 212 ever rate-limits a shared WARP/NAT64 IP, open the VM in GCP Console → Edit → Network interface →
  set **External IPv4** to **Ephemeral** (~\$3.65/mo).

---

## 4. Install Stock Terminal on the VM

```bash
sudo useradd --system --create-home --home-dir /var/lib/stockterminal --shell /usr/sbin/nologin stockterminal
sudo mkdir -p /opt/stock-terminal /var/lib/stockterminal/data
sudo chown -R stockterminal:stockterminal /opt/stock-terminal /var/lib/stockterminal

sudo -u stockterminal git clone https://github.com/nielstroep5-creator/stock-terminal.git /opt/stock-terminal
sudo -u stockterminal python3.12 -m venv /opt/stock-terminal/.venv
sudo -u stockterminal /opt/stock-terminal/.venv/bin/pip install --upgrade pip
sudo -u stockterminal /opt/stock-terminal/.venv/bin/pip install -r /opt/stock-terminal/deploy/requirements-server.txt

# Verify installation before migrating data
sudo -u stockterminal STOCKTERMINAL_DATA=/var/lib/stockterminal/data \
  /opt/stock-terminal/.venv/bin/python -m stockterminal.selftest
```

---

## 5. Migrate Your Data From Your PC

1. Close Stock Terminal on your Windows PC.
2. Move your old local backups (`data/backup/`, `data/terminal-before-*.db`) and a zip of `data/raw/` to your
   Google Drive to free ~42 GB on your PC.
3. Compress your live database, settings, and logos on Windows PowerShell:

```powershell
tar -czf st-migrate.tar.gz -C "data" terminal.db settings.json logos
```

4. Copy `st-migrate.tar.gz` to the VM over Tailscale (`scp st-migrate.tar.gz <user>@stock-terminal:/tmp/`), then unpack on the VM:

```bash
sudo tar -xzf /tmp/st-migrate.tar.gz -C /var/lib/stockterminal/data
sudo chown -R stockterminal:stockterminal /var/lib/stockterminal/data
rm -f /tmp/st-migrate.tar.gz
```

---

## 6. Enable Private HTTPS (Tailscale) & Start Services

1. Find your Tailscale MagicDNS hostname (`tailscale status`, e.g. `stock-terminal.tailxxxx.ts.net`).
2. Create `/etc/stockterminal.env` from the template:

```bash
sudo cp /opt/stock-terminal/deploy/stockterminal.env.example /etc/stockterminal.env
sudo nano /etc/stockterminal.env   # set STOCKTERMINAL_ALLOWED_HOSTS to your .ts.net hostname
sudo chmod 600 /etc/stockterminal.env
sudo chown root:stockterminal /etc/stockterminal.env
sudo chmod 640 /etc/stockterminal.env
```

3. Install and start the `systemd` units:

```bash
sudo cp /opt/stock-terminal/deploy/stockterminal*.service /etc/systemd/system/
sudo cp /opt/stock-terminal/deploy/stockterminal*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now stockterminal.service stockterminal-daily.timer stockterminal-earnings.timer
```

4. Expose it privately over Tailscale HTTPS (only reachable by your logged-in Tailscale devices):

```bash
sudo tailscale serve --bg http://127.0.0.1:8765
tailscale serve status
```

---

## 7. Connect Your PC Desktop App & Phone

- **Phone / Browser:** Open `https://stock-terminal.<your-tailnet>.ts.net` while Tailscale is on (add to Home Screen for an app-like icon).
- **PC Desktop Window (Thin Mode):**
  1. Open Stock Terminal locally on your PC → **Settings → Data and accounts → Cloud server**.
  2. Paste `https://stock-terminal.<your-tailnet>.ts.net` and restart Stock Terminal.
  3. The native Stock Terminal window now connects directly to your cloud server!
  4. Need local mode anytime (e.g. for multi-core `rulecheck` development)? Run:
     `.venv\Scripts\python.exe -m stockterminal.app --local`

---

## 8. Automated Weekly Backups to Google Drive

1. Configure `rclone` as the `stockterminal` user (link your 5 TB Google Drive as remote `gdrive`):

```bash
sudo -u stockterminal rclone config
```

2. Test a backup manually, then enable the weekly Sunday 03:30 timer:

```bash
sudo -u stockterminal STOCKTERMINAL_DATA=/var/lib/stockterminal/data \
  /opt/stock-terminal/.venv/bin/python /opt/stock-terminal/deploy/backup_to_gdrive.py --keep 8
sudo systemctl enable --now stockterminal-backup.timer
```

---

## 9. Smoke Test Checklist (First Few Weeks Before 1-yr CUD)

- [ ] `https://stock-terminal.<your-tailnet>.ts.net` loads in PC desktop app and phone browser
- [ ] `sudo -u stockterminal git -C /opt/stock-terminal pull` succeeds
- [ ] Trading 212 sync succeeds from Settings
- [ ] `stockterminal-daily.timer` ran cleanly at 07:00 (`journalctl -u stockterminal-daily`)
- [ ] `ntfy` test alert arrives on your phone
- [ ] Weekly `rclone` backup appears in `Google Drive/StockTerminal-Backups/`
- [ ] RAM & swap look healthy (`free -h`) and GCP Billing projection is on target → enable **1-year CUD** for `e2-small`

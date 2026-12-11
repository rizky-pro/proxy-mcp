# proxy-mcp (MCP gateway untuk Vibe cloud)

Menjalankan semua MCP server dari `~/.vibe/config.toml` (stdio & http) di server
Hetzner dan mengeksposnya sebagai satu endpoint MCP **streamable-HTTP** dengan
bearer token, sehingga bisa dipakai dari session **Vibe cloud** (yang tidak bisa
memakai stdio).

## Alur

```
Vibe cloud session ──HTTPS + Bearer──> Caddy (TLS) ──> gateway ──stdio──> npx tailwind / pubmed / designlang
                                                           └─http──> context7 / microsoft-learn / arca
```

Nama tool di cloud diberi prefix nama server, mis. `tailwind__convert_css_to_tailwind`.

## Keamanan: "kode rahasia" akses

Gateway **menolak start tanpa token** dan **menolak semua request tanpa
`Authorization: Bearer <MCP_AUTH_TOKEN>`** (401). Tanpa token yang benar,
tidak ada yang bisa memanggil satu pun tool MCP Anda — endpoint ini tidak bisa
diakses umum.

Token disimpan sebagai **GitHub Actions secret**, bukan di dalam kode:

1. Buka repo ini di GitHub → **Settings → Secrets and variables → Actions**.
2. Tab **Secrets** → **New repository secret**:
   - Nama: `MCP_AUTH_TOKEN` → nilainya adalah token acak panjang (mis. hasil `openssl rand -hex 32`). **Isi value-nya manual, jangan tempel ke chat atau file manapun.**
3. Tab **Variables** → **New repository variable** (untuk yang tidak rahasia):
   - `MCP_DOMAIN` → mis. `mcp.nama-domain-anda.com`

Catatan: nilai Secret tidak bisa dibaca kembali oleh siapa pun — termasuk
model AI dan tool GitHub API. Itu disengaja: artinya Vibe tidak akan pernah
melihat token Anda.

## Secret untuk deploy CI (opsional, jangan pernah diekspos)

Untuk deploy otomatis dari GitHub Actions ke Hetzner, buat juga:

- Secret `HETZNER_SSH_PRIVATE_KEY` — isi dengan private key SSH **khusus untuk
  deploy** (bukan key utama laptop Anda; buat key baru:
  `ssh-keygen -t ed25519 -C "github-actions-deploy"`).
- Variables `HETZNER_HOST` dan `HETZNER_USER` (mis. IP Hetzner dan `root`).

Aturan keras: nilai secret **tidak pernah di-echo ke log**, tidak pernah masuk
chat, dan tidak pernah dipakai langsung oleh agent/model. Workflow di
`.github/workflows/deploy.yml` memakainya lewat `ssh-agent` sehingga nilai
key tidak pernah muncul di log. Jika Anda butuh bantuan Vibe untuk setting
server Hetzner, pola amannya: Vibe menulis perintah/file, **Anda** yang
menjalankannya dari laptop dengan key Anda sendiri.

## Install di server Hetzner

1. Install Docker: `curl -fsSL https://get.docker.com | sh`
2. Clone repo ini ke server, mis. di `/opt/proxy-mcp`.
3. Salin config MCP Anda ke server (sekali saja):
   `mkdir -p ~/.vibe && cp config.toml ~/.vibe/config.toml`
   (atau clone dari repo config Anda; gateway membaca `~/.vibe/config.toml`).
4. Buat file `.env` di direktori repo (sudah di `.gitignore`, jangan di-commit):
   ```
   MCP_AUTH_TOKEN=<token-acak-yang-sama-dengan-secret-di-github>
   MCP_DOMAIN=mcp.nama-domain-anda.com
   ```
5. Jalankan: `docker compose up -d --build`
6. Arahkan DNS A record `mcp.nama-domain-anda.com` ke IP Hetzner.
7. Firewall hanya membuka 22, 80, 443:
   `ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw enable`

Cek salud: `curl -H "Authorization: Bearer $MCP_AUTH_TOKEN" https://mcp.nama-domain-anda.com/healthz`
(tanpa header → 401).

## Bagaimana semua MCP di config.toml "ter-install" di Hetzner

Tidak perlu install manual per-MCP. Saat gateway start, ia membaca
`~/.vibe/config.toml` lalu:

- server **stdio** (`tailwind`, `pubmed`, `designlang`) dijalankan otomatis
  via `npx -y <package>` — paketnya terunduh dan ter-cache di server saat
  pertama jalan;
- server **http/streamable-http** (`context7`, `microsoft-learn`,
  `arca-life-sciences`) langsung di-forward, tanpa perlu apa pun di server.

Server yang gagal start otomatis di-skip (log `[skip]`) dan sisanya tetap
jalan. Catatan: server yang butuh browser (playwright/dembrandt) tidak akan
jalan di server headless tanpa library browser — memang tidak ada di config
Anda saat ini.

## Cara mengakses dari Vibe cloud

1. Di Mistral Studio / Vibe, tambahkan **custom connector** (custom MCP server):
   - URL: `https://mcp.nama-domain-anda.com/mcp`
   - Header: `Authorization: Bearer <MCP_AUTH_TOKEN>`
2. Setelah terhubung, semua tool muncul di session cloud dengan prefix nama
   server, mis. `tailwind__convert_css_to_tailwind`, `pubmed__pubmed_search_articles`.

## Struktur repo

- `src/index.js` — gateway: load config.toml, koneksi ke semua server, expose `/mcp` (streamable-HTTP, stateless) + `/healthz`.
- `Dockerfile`, `docker-compose.yml`, `Caddyfile` — gateway + Caddy (TLS otomatis via Let's Encrypt).
- `.github/workflows/deploy.yml` — deploy CI opsional via SSH (memakai secret, tanpa mengekspos nilainya).
- `.gitignore` — `node_modules/`, `.env`, log. **Jangan pernah commit `.env` atau token apa pun.**

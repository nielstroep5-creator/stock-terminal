# AI Setup for Stock Terminal (Google AI Studio + Google Colab)

Stock Terminal supports **three AI modes** in **Settings → AI**, all without touching a paid Google Cloud billing account:

---

## Mode 1 (Recommended Default): Google AI Studio Free Tier

Instant 1-click AI overviews (~2–5s) on both a local PC and a 24/7 cloud server using a free, unbilled Google AI Studio API key.

1. Open [Google AI Studio](https://aistudio.google.com/) and click **Get API key** (create a key on a free, unbilled project — no credit card required).
2. Open **Stock Terminal → Settings → AI**, choose **AI Studio (Free)**, paste your key, and click **Test & save**.
3. Default model is `gemini-3.8-flash`, with `gemini-4-hydrogen` and `gemini-3.5-flash` selectable in the **AI model** dropdown.

---

## Mode 2: Google Colab Headless GPU (MCP + Ollama)

Uses your **200 monthly Google Colab CCUs** headlessly via Google's official MCP endpoint (`https://colaboratory.googleapis.com/mcp`) — **no browser tab and no Cloudflare Tunnel needed**, works on both a local PC and a 24/7 cloud server.

### How it works (and protects your CCUs)
- When you generate an overview, Stock Terminal spins up a headless Colab **T4** or **L4** GPU (`create_runtime`), starts **Ollama** inside the VM, pulls your selected model (`gemma4:12b` / `qwen3.5:9b` on T4, or `qwen3.8:27b` / `gemma4:27b` on L4), and runs inference via `execute_code`.
- While warm, subsequent stocks reuse the same GPU (~5–10s per stock).
- **Strict CCU protection:** Stock Terminal automatically calls `delete_runtime` after your configured idle timeout (default **15 minutes**), on server shutdown (`atexit` + FastAPI shutdown), or immediately when you click **Stop Colab GPU** in Settings or on the stock's AI overview card.

### One-time `gcloud` setup (on an unbilled project)
```bash
# 1. Enable the free Colab API on an unbilled Google Cloud project
gcloud services enable colaboratory.googleapis.com --project=YOUR_UNBILLED_PROJECT

# 2. Authenticate local Application Default Credentials (ADC) with the Colab scope
gcloud auth application-default login \
  --scopes=openid,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/colaboratory

# 3. (Optional) Set your quota project on the ADC file
gcloud auth application-default set-quota-project YOUR_UNBILLED_PROJECT
```

Then in **Stock Terminal → Settings → AI**:
1. Choose **Colab GPU (MCP)**.
2. Leave **Use local gcloud ADC credentials** checked (or paste your `application_default_credentials.json` / OAuth refresh token JSON directly).
3. Choose **T4** (faster cold start) or **L4** (larger models), choose your **Auto-stop** idle timeout (`10m` / `15m` / `30m`), and click **Test & save**.

---

## Mode 3: Interactive Colab Notebook + Cloudflare Tunnel (or Local Ollama)

Run `colab/stock_terminal_ai.ipynb` directly in Google Colab when you want interactive browser sessions with `google.colab.ai` (Gemini) or GPU Ollama over a Cloudflare Tunnel.

### Two ways to run inside the notebook

| `BACKEND` | Runtime | What it uses | Best for |
| --- | --- | --- | --- |
| `colab_ai` (default) | **CPU** | Colab's built-in `google.colab.ai` (Gemini / Gemma) | Fast ~10-second startup and ~0.08 CCU/hr usage |
| `ollama` | **GPU** (`T4`, `L4`, or `A100`) | Open-weight models (`qwen2.5:14b`, `gemma3:12b`, etc.) on Colab's GPU | Interactive GPU experimentation |

### Quick setup (5 steps)
1. Open [Google Colab](https://colab.research.google.com/) and upload `colab/stock_terminal_ai.ipynb` (or open it directly from GitHub).
2. In **Cell 1**, pick `colab_ai` (CPU) or `ollama` (GPU) and click **Runtime → Run all**.
3. Wait for **Cell 4** to print your **Server URL** (`https://....trycloudflare.com`) and **Access Token**.
4. Open **Stock Terminal → Settings → AI**, choose **Tunnel / Local**, paste the **Server URL** and **Access Token**, and click **Test & save**.
5. For local Ollama without Colab: choose **Tunnel / Local**, set URL to `http://127.0.0.1:11434`, leave Access Token blank, and click **Test & save**.

### Optional: permanent Cloudflare Tunnel URL
1. In [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) (free plan), create a tunnel pointing a public hostname to `http://127.0.0.1:8000` and copy its token.
2. In Google Colab **Secrets**, add `CLOUDFLARE_TUNNEL_TOKEN` and `STOCK_TERMINAL_TOKEN`.
3. In **Cell 1**, set `TUNNEL_MODE = "named"` and run all cells.

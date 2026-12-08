# Google Colab AI for Stock Terminal

Run Stock Terminal's AI Overview using your **Google Colab / Google AI Pro** account — without Google Cloud billing or paid Gemini API keys.

## Option 1 (Recommended for 24/7 / Cloud Server): Google Colab Headless API (MCP)

Uses Google's official hosted Colab MCP endpoint (`https://colaboratory.googleapis.com/mcp`) — **no browser tab and no Cloudflare Tunnel needed**. When you click **Generate AI overview**, Stock Terminal refreshes your OAuth token, spins up a CPU runtime (`create_runtime`), runs `google.colab.ai.generate_text()` (`execute_code`), and tears the runtime right back down (`delete_runtime`).

1. Obtain an OAuth refresh token with the `https://www.googleapis.com/auth/colaboratory` scope (for example via `google-colab-cli` → `~/.config/colab-cli/token.json`, or `gcloud auth application-default login --scopes=openid,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory`).
2. Open **Stock Terminal → Settings → AI**, choose **Colab Headless (MCP)**.
3. Paste the credentials JSON (or enter **Client ID**, **Client Secret**, and **Refresh Token** individually) and click **Test & save**.
4. Open any stock and click **Generate AI overview** — works on both a local PC and a 24/7 cloud server.

---

## Option 2: Interactive Colab Notebook + Cloudflare Tunnel

Run `colab/stock_terminal_ai.ipynb` directly in Google Colab when you want to use GPU CCUs with Ollama or keep a warm notebook session open.

### Two ways to run inside the notebook

| `BACKEND` | Runtime | What it uses | Best for |
| --- | --- | --- | --- |
| `ollama` (default) | **GPU** (`T4`, `L4`, or `A100`) | Open-weight models (`qwen2.5:14b`, `gemma3:12b`, `deepseek-r1:14b`, `llama3.1:8b`) running on Colab's GPU | Spending monthly Colab CCUs with full control over the model |
| `colab_ai` | **CPU** | Colab's built-in `google.colab.ai` (Gemini / Gemma) | Fast ~10-second startup and minimal CCU usage |

## Quick setup (5 steps)

1. Open [Google Colab](https://colab.research.google.com/) and upload `colab/stock_terminal_ai.ipynb` (or open it directly from GitHub).
2. If using `ollama`, choose **Runtime → Change runtime type → T4 GPU** (or L4 / A100).
3. In **Cell 1**, choose `BACKEND` and model, then click **Runtime → Run all**.
4. Wait for **Cell 4** to print your **Server URL** (`https://....trycloudflare.com`) and **Access Token**.
5. Open **Stock Terminal → Settings → AI**, paste the **Server URL** and **Access Token**, and click **Test & save**.

> Stock Terminal caches every generated overview in your local database (`data/terminal.db`). Once generated, a stock's overview stays available instantly even after you close the Colab tab.

## Optional: permanent URL (no copy-pasting every session)

Quick tunnels generate a new `trycloudflare.com` URL each time you start Colab. To keep one permanent URL and token across sessions:

1. In [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) (free plan), go to **Networks → Tunnels → Create a tunnel**, point its public hostname (e.g. `ai.yourdomain.com`) to `http://127.0.0.1:8000`, and copy the tunnel token.
2. In Google Colab, click the **Secrets (key icon)** in the left sidebar and add:
   - `CLOUDFLARE_TUNNEL_TOKEN` — your Cloudflare tunnel token
   - `STOCK_TERMINAL_TOKEN` — any long random password you choose
3. In **Cell 1**, set `TUNNEL_MODE = "named"` and run all cells.
4. Put your permanent URL and `STOCK_TERMINAL_TOKEN` into Stock Terminal **Settings → AI** once — after that, you only need to press **Run all** in Colab whenever you want to generate new overviews.

## Also works with local Ollama / LM Studio

Stock Terminal talks to any OpenAI-compatible `/v1/chat/completions` endpoint. If you prefer running a local model on your own PC without Colab:
- **Ollama**: Server URL `http://127.0.0.1:11434`, leave Access Token blank, set Model to e.g. `qwen2.5:14b`.
- **LM Studio**: Server URL `http://127.0.0.1:1234`, leave Access Token blank, set Model to your loaded model name.

<p align="center"><img src="public/logo.svg" width="96" alt="Voltane logo"></p>

<h1 align="center">Voltane</h1>

<p align="center"><b>Intelligence, yours to trade.</b><br>A temporary market for AI tokens on Robinhood Chain.</p>

Buy DeepSeek, Z.ai, and Qwen tokens by the million. Use what you need in chat or through your agent. Sell, rent out, or lend what remains.

> [!IMPORTANT]
> Voltane is a short-lived service with a fixed closing date, shown on every page. When it closes, credits are bought back at the floor price and balances are returned. Any related coin has no use after that date. The service is in closed testing right now.

## What it does

| Page | What happens there |
|---|---|
| **Chat** | Ask a model and pay only for the tokens each answer uses |
| **Market** | Market and limit orders, an order book, and swaps between models |
| **Rent & lend** | Rent out idle tokens for a set time, or lend them against 150% collateral |
| **Loop** | A wallet for an AI agent, with its own API key, balance, and daily limit |
| **Balance** | Deposit and withdraw USDG on Robinhood Chain |

A long/short module is also in the code. It is switched off in the mainnet settings.

## How prices work

Each model has an issue price, which is the most the app charges, and a buyback price, set at 80% of the issue price. Trades between users move the price inside that range. The app always buys tokens back at the floor while the service is open.

## How it is built

```
Browser ──sealed messages──▶ Cloudflare Worker ──▶ AI provider
   │                               │
   └── OKX Wallet login            └── Durable Object: ledger, order book, loans, limits
                                   │
                                   └── Robinhood Chain: reads USDG deposits
```

- **Ledger.** Double entry, in whole micro-dollars and whole tokens. Every action is atomic: it completes in full or rolls back.
- **Repeat protection.** Actions carry an idempotency key, so a double click runs once.
- **Deposits.** Only confirmed USDG transfers from a wallet linked to the account are credited.
- **Loop API.** OpenAI compatible, at `/v1/chat/completions`.

## Know this before you use it

- **It is custodial.** Deposits sit in one treasury address run by the operator, and withdrawals are sent by hand.
- **Chats are not end-to-end private.** Messages are encrypted from your device to the server, which opens them in memory and passes them to a third-party AI provider. The server does not store them, but both the server and the provider can technically process them.
- **It has not been audited** by a third party.
- **It is not affiliated** with Robinhood, Paxos, OKX, or the makers of the models.

## Run it locally

You need Node.js 24 or newer. The local version uses a simulated chain and a test balance with no cash value.

```bash
npm install
npm run keys -- local
npm run ui
npm run dev
```

Open http://localhost:8787 and sign in with any name. Chat gives a placeholder reply until you add an AI provider key to `.dev.vars`.

## Tests

```bash
npm test            # engine, ledger, encryption, deposits, and AI provider handling
npm run typecheck
npm run e2e         # full flow against the running local server
```

One engine test runs 12,000 random actions and checks that balances still reconcile and reserves still cover every buyback.

## Layout

| Path | Contents |
|---|---|
| `src/` | Worker, trading engine, ledger, chain reader, message encryption |
| `ui/` | Landing page and app |
| `client/` | Browser side of the message encryption |
| `scripts/` | Local chain, key generation, operator tools |
| `test/` | Unit and engine tests |

Keys are never part of this repo. `npm run keys` writes them to files that git ignores.

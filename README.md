# Stream Lab

An Nx monorepo for learning how a streamed Claude reply works.

| Project | Path | What it is |
|---|---|---|
| `api` | `apps/api` | NestJS backend that calls the Claude API and streams replies (own `package.json` and `node_modules`) |
| `web` | `apps/web` | Angular app that shows each stage: system prompt, request, stream timeline, token simulation |

## Setup

```sh
npm install                 # Nx and the Angular app
npm ci --prefix apps/api    # the backend's own dependencies
cp apps/api/.env.example apps/api/.env   # then set ANTHROPIC_API_KEY (or run `ant auth login`)
```

## Run

```sh
npx nx serve web            # starts api (port 3000) and the app (port 4200), /claude is proxied to the api
```

Other targets: `npx nx build api`, `npx nx test api`, `npx nx lint api`, `npx nx e2e api`, `npx nx build web`, `npx nx lint web`.

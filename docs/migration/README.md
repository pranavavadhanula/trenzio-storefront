# TREVORI Migration — Documentation Index

**Status:** Milestone 0 (audit + architecture + migration plan) complete.
**Application source changed:** none. Only this new `docs/migration/` folder was added.
**Next action:** review these documents and approve the safe Milestone 0 code fixes.

---

## Why this folder exists

The goal is to move from the current React + Vite site to:

1. A working **Next.js** e-commerce website.
2. An **Expo** mobile app for Android and iOS.
3. A **shared backend** and shared product data.
4. A **Three.js 3D wardrobe** on the website.

This folder records what exists today, what is risky, what the target architecture is, and the order in which to change things safely.

---

## Documents

| File | What it covers |
|---|---|
| [`01-current-architecture.md`](./01-current-architecture.md) | What the project is today: frontend, backend, database, integrations, deployment, and known gaps. |
| [`02-security-and-risks.md`](./02-security-and-risks.md) | Security findings, severity, and the full risk register. |
| [`03-target-architecture.md`](./03-target-architecture.md) | Recommended target architecture, repository layout, API contract, and the Next.js Route Handlers decision. |
| [`04-milestone-0-and-release-plan.md`](./04-milestone-0-and-release-plan.md) | Milestone 0 checklist, the smaller first release, and beginner-friendly milestones. |

---

## Decisions already agreed

1. **Backend:** start with Next.js Route Handlers, but only if they safely cover the requirements. A separate Node service is allowed only with a written reason first.
2. **Repository:** keep the Vite app untouched; add `next-web/` and `mobile/` alongside it. Do not delete or reorganise the existing project during the initial migration.
3. **Mobile auth:** bearer + refresh tokens, while the website keeps its existing HttpOnly cookie behaviour.
4. **Admin:** keep the existing admin on the legacy Vite app during migration; port it to Next.js later.
5. **Timeline:** prioritise a small, working first release over the full scope in one go.
6. **Safety:** no destructive changes and no removal of existing functionality.

---

## Approval gates

- **Gate A (now):** approve this audit and the Milestone 0 checklist.
- **Gate B:** approve the safe code fixes in Milestone 0 (token removal, Shopify API version, AI route parity, tests).
- **Gate C:** approve scaffolding `next-web/` and starting the shared API work.
- **Gate D:** approve production cutover only after the Next.js site reaches checkout parity.

Nothing beyond Gate A has been started.

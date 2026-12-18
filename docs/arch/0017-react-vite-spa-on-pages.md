---
type: adr
project: "[[sigwell]]"
summary: "The dashboard is a React + Vite single-page app served as static files from Cloudflare Pages, using no Worker CPU per page view."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# React + Vite single-page app on Cloudflare Pages

## Context
The dashboard needs a frontend framework and hosting ([08](../08-stack-decisions.md) #9). Server rendering on Workers would use the Worker CPU and request allowances on every page view.

## Decision
Build the dashboard as a **React + Vite SPA**, deployed to Pages as the project `pulse-dashboard`. The API lives under `/api/*` on the same origin ([[0013-one-origin-for-dashboard-and-api]]).

## Alternatives considered
- Doc 08 records only the option chosen, which matched the recommendation. The other options offered in the stack decisions round aren't recorded.

## Consequences
- $0, and no Worker CPU per page view.
- Build-time settings such as `VITE_INGEST_HOST` must be passed to the CI build, or the deployed Members & keys page shows "Ingest host not configured" (fixed in commit `f38621b`).

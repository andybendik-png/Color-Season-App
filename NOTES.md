Firebase project: color-season-app
Console: https://console.firebase.google.com/project/color-season-app/overview
Redeploy rules: firebase deploy --only firestore:rules --project color-season-app

- 2026-11-27: Claude auto-merge (.github/workflows/claude-automerge.yml): any push to claude/** is merged into main (no-ff; NOTES/PROGRESS/*.md conflicts union-merged, code conflicts fail and leave main untouched), gated with install/test/build, pushed, then deploy.yml is dispatched. Deploy concurrency now queues instead of cancelling.
- 2026-11-27: automerge test line (claude/automerge-test).
- 2026-11-27: doc-conflict test line from a branch based on the older main.

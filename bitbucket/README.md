# Precedent for Bitbucket

A small companion app that checks Bitbucket pull requests against the decisions in your
Precedent ledger (the Jira app in the folder above).

Forge does not let one app hold Bitbucket workspace scopes and Jira or Confluence site scopes at
the same time, so this is a separate Forge app. It never sees your ledger: for each pull request
it sends the title, the description and the dependency manifest parts of the diff to Precedent's
web trigger, and Precedent answers with the verdict.

## What it does

- **Merge check "Precedent decision check"** (on push and at merge time). Precedent reads which
  dependencies the PR adds or removes (package.json, requirements.txt, pyproject.toml, go.mod,
  pom.xml, build.gradle, Gemfile, Cargo.toml, composer.json, pubspec.yaml, .csproj, Dockerfiles,
  docker-compose files, Terraform providers) and checks them like an issue description:
  `pg` → `mongoose` reads as "Adopt MongoDB, remove PostgreSQL".
  - A **conflict** fails the check, and the PR gets one comment that quotes the decision and its
    reason. The comment is posted again only when a new decision is involved.
  - A **possible** conflict passes, with a comment.
  - If Bitbucket does not return the diff, only the title and description are checked, and the
    message says so.
  - If Precedent cannot be reached, the check **passes** and says so. A ledger outage should not
    stop a release. To block merges on a conflict, tick *Required* when you add the check
    (Bitbucket Premium); otherwise it warns without blocking.
- **Workspace settings → Forge Apps → Precedent**: paste Precedent's address and key. Both are
  checked before they are saved, and the key is kept in Forge's encrypted secret storage.

## Set it up

You need Forge CLI 16, a Bitbucket Cloud workspace where you are an admin, and Precedent
installed on your Jira site.

```bash
cd bitbucket
npm install
forge register        # creates the companion app under your developer account and writes its id into manifest.yml
forge deploy -e production
forge install -e production --product bitbucket   # pick your workspace
```

`forge register` and `forge install` ask you to accept the developer terms and approve the
app's permissions: reading pull requests and repositories, commenting on pull requests, storage,
and calling Forge web triggers (`*.hello.atlassian-dev.net`).

Then:

1. In Jira, open **Apps → Decision Ledger → Import & settings → Pull request checks
   (Bitbucket)** and choose **Create key** (Jira administrators only). Copy the address and the
   key: the key is shown once.
2. In Bitbucket, open **Workspace settings**. **Forge Apps** is a collapsed group at the bottom of
   the left menu: expand it, choose **Precedent**, paste both, and choose **Connect**.
3. In each repository, open **Repository settings → Workflow → Custom merge checks**. Next to
   **Precedent for Bitbucket**, choose **Add check**, pick **Precedent decision check** and the
   branch (usually the main branch), and save. Leave it *Not required* to warn only; *Required*
   blocks merges on a conflict and needs Bitbucket Premium. On Premium, a workspace admin can add
   it once for every repository under **Workspace settings → Workflow → Custom merge checks**.
4. To try it, open a pull request titled "Move orders to MongoDB" (or one that adds `mongoose` to
   `package.json`) against a ledger that rejected MongoDB. Merge checks run on pull requests only:
   a commit pushed straight to the main branch is not checked.

To revoke access, choose **Revoke key** in the Decision Ledger. The companion app then passes
every check without asking Precedent until it gets a new key.

## Limits

- It reads dependency manifests, not source code: a new `import` with no manifest change is not
  checked. PR titles and descriptions are checked too, so "Move orders to MongoDB" is caught
  either way.
- A key gives read access to verdicts and decision titles (not the full ledger). Treat it like a
  password and replace it if it leaks.

# Confluence in OpenChamber

Read Confluence Data Center pages beside a local chat. Share selected text in a draft, then review and publish a targeted change or a new child page. Requires local OpenChamber 2.11.1 or later (extension API v1). The target is Data Center 10.2.19; real-site behavior is unverified.

## Install locally

1. In **Settings → Extensions → Browse folder**, select the top-level `openchamber-confluence` folder containing `package.json`, `panel/` and `service/`. Click **Add** and approve **service**, the sole requested capability. A current clone includes both built scripts. No build tools, Confluence CLI, OpenCode plugin or separate server are needed.
2. In the extension's settings, enter the HTTPS site URL including any context path, for example `https://wiki.example.org/confluence`. Use the canonical address without a page path, query, credentials or fragment. Set **Personal access token** in the secret field. Changes save on blur.
3. Open **Confluence** in the right rail. Check the URL, click **Connect** and verify the account. The service uses the laptop's network routing and trusted TLS roots. A changed origin or context path requires a new token. For a rotated token use **Settings → Reconnect** in the panel.

If you received a packaged build, select `dist/openchamber-confluence/` or `dist/openchamber-confluence.zip`. On a managed laptop where ZIP installs are disabled, use an administrator-approved folder install if local folders are permitted. If policy restricts local extensions, have the administrator review the package and distribute it through the company's approved extension source. Keep enterprise restrictions in place.

## Read and discuss

- Expand a space, then a page's disclosure arrow. **Load more** advances that list. Recent pages and history fetch the current published version when opened. Page-ID and `/display/SPACE/Title` links stay in the reader. **Open in Confluence** uses the host's browser preference.
- **Search** with **All spaces** selected: enter a space name, space key or page text and press Enter or **Find**. Matching spaces appear above pages. Expand a result to browse it, or choose a space from the scope menu to search just its pages. The menu includes favorites, loaded spaces and spaces found by search.
- Select **☆** beside a space or page in the tree, results or reader. Open **Favorites** to expand saved spaces and revisit saved pages. Select **★** to remove a bookmark. Favorites stay on this device and do not change your Confluence favorites.
- Select text and click **Comment on selection**. Add a private note to the draft. Repeat to collect annotations. This never posts a Confluence comment.
- **Add page to chat** previews the selected page or section. **Add to draft** confirms the preview in one step. **Cancel** leaves the draft unchanged. Only pressing **Send** submits the draft to your AI provider. Sections include subordinate headings. Long pages default to a section; explicitly choose the entire page for labeled, ordered insertions of at most 16,000 characters each. **Resume** continues at the first unacknowledged part.
- Annotations and edit requests have a separate confirmation. **No** leaves the draft unchanged. **Yes, don't show again** remembers consent for this connection. Reset it in the panel's **Settings**, or enable **Always confirm annotations and edit requests** in the extension's settings.

## Review and publish

In an existing chat, select a unique paragraph or plain passage and choose **Ask agent to edit**. The page action also lets you target a section or create a child under this page. Whole-page context is optional for targeted edits. Creation shares the parent reference and your instructions. Check the shared text before adding it. The draft asks for a single fenced `confluence-proposal` JSON object with the supplied `requestId`, native `storage`, and a `title` for creation only.

On the assistant's reply, open **More actions → Review in Confluence**. Check destination, account, base version and exact storage in **Changes**, then compare **Preview** and **Original**. The preview approximates the proposed fragment locally; it never invokes a macro converter or creates a temporary page. **Request changes** invalidates this review and adds your feedback and a new request ID to the unsent draft. **Discard** forgets the proposal. Only **Publish** authorizes a write.

The service rereads the published page, including its storage and destination, then updates with the next version and conflict policy `abort`, or creates the reviewed child under the checked parent. A conflict requires a new request. Confluence can normalize storage and enforce additional restrictions. Other people's unsaved edits may be invisible: check with collaborators before publishing. There are no calls to draft endpoints.

### Content and limits

- The reader uses sanitized `body.view`: headings, lists, tables, panels, code, static macro output and protected PNG, JPEG, GIF or WebP attachments up to 4 MB. Remote images, embedded frames, active content, arbitrary styles and unsupported widgets are suppressed. Interactive macros may show a labeled placeholder. Use the site for full fidelity.
- Proposed native fragments support paragraphs, headings, inline emphasis/code, lists, blockquotes, tables, HTTPS links, internal `ac:link` with `ri:page`, and standard one-, two- and three-cell layouts. Supported structured macros: `panel` and `expand` with a title and rich body; `status` with title, colour and subtle; `code` with a plain text body, language, title, line numbers, first line and collapse. See the synthetic `rich` example in `test/fixtures/confluence.ts`. Active HTML, unknown macros, arbitrary attributes, external entities and attachments in proposals are rejected.
- Targeted edits splice a unique native range. Use top-level paragraphs or headings with simple formatting, plain unambiguous text within a paragraph, or contiguous simple sections. A standalone status without an identifier can be matched by its unique label. Select a smaller target if identifiers, tables, complex formatting, macros, ambiguous headings or rendered differences prevent a safe match. Protected content outside the range remains byte-for-byte unchanged. No whole-page rewrites or manual editing.
- Replies must be shorter than 200,000 characters; requests above 64,000 characters need the SDK byte channel. Input is capped at 850,000 bytes. REST responses are limited to 12 MB and panel replies to 7.9 MB. Open a smaller page or request a smaller change if a limit is reached.

### Privacy and storage

Browsing and searching go only through the local extension to the configured site. The service uses an authenticated loopback listener. It reads the PAT through the host's `readSettings()`; it never gives the token to the panel, composer or agent. Only the simulator can use HTTP, with a disposable port-bound loopback credential. Redirects are refused. The service keeps token fingerprints pinned to destination hashes across restarts. It stores consent, the active identity and up to ten recent page IDs and titles in the extension's private data folder. Changing the connection clears remembered sharing and recent references.

Favorites store only space keys and names or page IDs and titles, grouped by site and account. They survive restarts and reconnects. If the site supplies only a display name, a new token starts a separate list. Saved labels can remain after permissions change. Opening a page or expanding a space checks current access.

Page snapshots and publication authority live in service memory. Requests expire after 30 minutes or earlier on service restart, idle shutdown (10 minutes), eviction or connection change. A lost snapshot requires a fresh request. The extension cannot read the chat transcript; it receives the single reply you choose. Drafts may persist locally. Sent text can reach your configured AI provider and enabled routing or classification services. Share only allowed content. A draft can contain earlier annotations or pasted text; inspect all of it.

OpenChamber stores secret settings in a local user-protected file. The approval flow controls this extension's own requests. An unrestricted process or agent shell under the same OS user could independently read local files or contact the site. For stronger protection, run the agent separately with restricted filesystem and network access. No agent-side token is required.

### Troubleshooting

- **This panel has no built script:** OpenChamber needs both `panel/main.js` and `service/main.js`. Update your checkout to a revision containing both files and select the folder containing `package.json` again. For a GitHub source ZIP, extract it first.
- **Cannot connect / redirect:** check the canonical site and context path, VPN and trusted corporate CA. Ask IT to resolve trust or proxy issues. Keep certificate verification enabled.
- **Invalid token / access denied / missing:** rotate an expired PAT. Check the active account and page, space or attachment permissions on the site. Restricted pages can look missing. Respect rate limits.
- **Conflict or duplicate title:** reload the destination, check for changes and start a fresh request with the right target or a unique title.
- **Unconfirmed publication:** the service attempts a read-back after an ambiguous response. It never retries a write. Check the page and version history in Confluence before initiating a fresh request, especially after connection loss.

## Development and local demo

On macOS use Node 24, npm, Git, `zip`/`unzip` and Google Chrome. Bun 1.5.0, the SDK and the browser driver are project dependencies. From a clean checkout:

```sh
npm ci
npm run verify
npm run setup:e2e
npm run e2e
npm run demo
```

`npm test` builds and runs fast Node tests, including HTTP tests against the bundled service. After changing the TypeScript, stage the rebuilt `panel/main.js` and `service/main.js` with the source. `npm run verify` checks that Git tracks both bundles and that a rebuild matches the staged files, alongside TypeScript and SDK checks. `npm run package` builds, validates and zips the runtime files, README and third-party notices. The source checkout needs no adjacent OpenChamber checkout.

`setup:e2e` downloads the pinned upstream [2.12.1 verification stand](https://github.com/openchamber/openchamber/blob/v2.12.1/scripts/verify/DOCUMENTATION.md) under `.verify/host`, its frozen dependencies, OpenCode and ripgrep. The stand creates a disposable project, HOME, data folder and Chrome profile, and blocks outbound traffic during scenarios. A synthetic provider records model inputs in memory. An ephemeral Node fixture implements only the used [10.2.19 REST operations](https://developer.atlassian.com/server/confluence/10.2.19.swagger.v3.json) with predefined rendered examples. No Docker, Confluence installation, license, real AI provider, corporate access or user credentials are involved.

`demo` opens the synthetic **Deployment guide** at version 12 in a real review. Try the three tabs, then discard or publish. Close the demo tab or press Ctrl-C to stop the disposable stand. `e2e` automates the workflow, including a colleague publishing first, and writes screenshots and synthetic request counts to `test-results/`.

### Release evidence

Tested on macOS with OpenChamber **2.12.1**, its pinned OpenCode 2.6.7, Chrome 159.0.8154.113, Node 24.16.0 and Bun 1.5.0. The host ran the built extension with the synthetic Data Center fixture. The minimum host 2.11.1 was not used for acceptance.

In the source checkout: [Search](test-results/search.png), [Favorites](test-results/favorites.png), [Add page to chat](test-results/share.png), [Changes](test-results/changes.png), [Preview](test-results/preview.png), [Original](test-results/original.png), [publication](test-results/published.png), [blocked conflict](test-results/conflict.png) and [request counts](test-results/summary.json). The discard and publication counts are cumulative for the first guide. The fixture resets before the conflict and again before the large reply and child creation.

## Work-laptop checklist (separate, unverified)

1. Confirm local installation and AI-sharing policy with IT. Connect on the authorized network and check the account.
2. Browse a known page. Compare headings, tables, macros and a protected image against Confluence.
3. Try a non-sensitive selection. Check consent, draft contents and cancellation before sending anything.
4. Only with authorization, create a disposable child and publish a small targeted update. Verify version history and unaffected content on the site.

Keep internal URLs, tokens, exports and screenshots on the work laptop. The simulator cannot verify corporate TLS, company policy, custom macro fidelity or server-side normalization. Cloud, legacy Server, hosted deployment and multiple accounts are outside this extension's scope.

# Explorer UI

The single-page app of the OpenServiceBus Explorer: React, TypeScript, Vite, Tailwind CSS and
[shadcn/ui](https://ui.shadcn.com) components. Features are documented in
[docs/Explorer.md](../../../docs/Explorer.md).

Requires an LTS release of Node.js: 22.18 or later.

```bash
npm ci
npm run dev      # dev server with hot reload, proxies /api to the Explorer
npm run lint
npm test
npm run build    # type check and build into ../wwwroot
```

## Structure

| Path | Contents |
| ---- | -------- |
| `src/store.tsx` | connection, entities, selection and refresh state |
| `src/lib/` | API client, formatting, theme, variables, message drafts |
| `src/components/layout/` | top bar, sidebar, status bar |
| `src/components/entity/` | namespace table, entity page, overview, rules, metrics |
| `src/components/messages/` | message list, inspector, send form |
| `src/components/library/` | canned messages and environments pages |
| `src/components/dialogs/` | create, rule, dead-letter, resend and confirm dialogs |
| `src/components/ui/` | shadcn/ui components, added with `npx shadcn add <name>` |

Colors, radii and type sizes are design tokens in `src/index.css`, defined once for the light
theme and once for the dark theme. Use the tokens instead of fixed colors in components.

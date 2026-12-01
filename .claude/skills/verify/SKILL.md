---
name: verify
description: Build the site and drive it in a real browser to confirm a change works.
---

1. `pnpm build`, then serve it: `PORT=3111 pnpm dev`, or any static server over
   `.vercel/output/static` that maps a directory to `index.html` and a miss to
   `404.html`. `/_vercel/image` and `/_vercel/insights` exist only on Vercel;
   stub them, and give stub images the ratio in `app/data/image-dimensions.json`.
2. For a change to CSS, fonts or markup, copy `.vercel/output` aside before the
   change and compare the two builds: text positions, computed styles and
   screenshots, both themes, at 390, 800, 1440 and 2000 wide. Open every
   `<details>` and await `document.fonts.ready` first. Mask `video` and `iframe`.
3. Drive with Playwright, at a desktop size and with `isMobile` + `hasTouch`:
   - soft navigation: head and `<main>` match a hard load of the same URL
   - a table-of-contents link scrolls without refetching; back restores scroll
   - Ctrl+K, type, Enter; Escape; reopen after a navigation
   - homepage: hover and open a post, drag, Ctrl+W, maximize, minimize, theme
     toggle reaches open windows, calculator boots (a `z80e.js.mem` 404 is normal)
   - a phone loads no island on `/` until the calculator is tapped
   - block or delay `router.*.js` and `island.*.js`: clicks must still land
4. Log requests while scrolling a post to the end. Nothing should fetch
   `feed.xml`, the page's own partial, or one partial twice.

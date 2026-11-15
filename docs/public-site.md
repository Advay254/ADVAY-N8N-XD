# Public website and SEO

The root of the service serves a small public website. It never mentions or links to the login page or the dashboard, whatever ADMIN_PATH is.

## Public pages

`/`, `/about`, `/blog`, `/blog/<slug>`, plus `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/site.webmanifest`, `/favicon.svg`, `/logo.svg` and `/og.svg`. The sitemap lists only the public pages.

Everything else answers with `X-Robots-Tag: noindex, nofollow`.

## Environment

`PUBLIC_URL` sets the address used in canonical links, the sitemap and social cards (for example `https://gateway.example.com`). On Render, `RENDER_EXTERNAL_URL` is used when `PUBLIC_URL` is not set. Set `PUBLIC_URL` once you attach a custom domain.

The product name comes from the same service name setting as the rest of the app.

## Replacing the placeholder brand

- Logo: edit `logoMark()` in `src/site/layout.js`. It feeds the header, the favicon and `/logo.svg`.
- Social image: `/og.svg` is a placeholder. WhatsApp, Facebook and X do not show SVG previews. When you have the official image as a PNG (1200 by 630), put it at `public/og.png`, serve it from `src/routes/landing.js`, and change the `og` constant in `head()` in `src/site/layout.js` to `/og.png`.

## Adding a blog post

Add an object to `POSTS` in `src/site/posts.js` with `slug`, `title`, `description`, `date`, `read` and `body` (trusted HTML). It appears on the blog, in the sitemap and in `llms.txt` automatically.

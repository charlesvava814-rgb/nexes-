# Your own RSS proxy (optional, the most reliable fix)

**Status in this project:** `CUSTOM_PROXY` in `site/js/news-sources.js` is set to `https://nexus-news-proxy.charlesvava814.workers.dev/`.
If the Worker's code changes (for example new feed hosts), paste the current `cloudflare-worker.js` into it and deploy again.
AllOrigins and CodeTabs remain the fallback if the Worker is down.

NEXUS reads news feeds through a proxy, because browsers are not allowed to read other websites' feeds directly.
By default it tries two free public proxies (allorigins, then codetabs). Free public proxies are rate-limited and
sometimes down. If feeds still do not appear for you, run your own: it is free, takes about 10 minutes, and needs no
command line. Netlify drag-and-drop cannot host a proxy function (functions need Git or the Netlify CLI), so use a
Cloudflare Worker.

1. Make a free account at cloudflare.com and open **Workers & Pages** in the dashboard.
2. **Create** a Worker (the "Hello World" starter is fine), give it a name such as `nexus-rss`, and **Deploy** it.
3. Click **Edit code**, delete everything in the editor, paste the whole of `cloudflare-worker.js` from this folder,
   and **Deploy** again.
4. Copy the Worker's address (it ends in `.workers.dev`). Opening
   `https://YOUR-ADDRESS.workers.dev/?url=https%3A%2F%2Ffeeds.bbci.co.uk%2Fnews%2Fworld%2Frss.xml` in a browser should
   show the BBC feed as XML text.
5. In **`site/js/news-sources.js`**, set
   `const CUSTOM_PROXY = "https://YOUR-ADDRESS.workers.dev";` (no slash at the end), save, and drag the `site`
   contents to Netlify again.

The Worker only fetches the news websites listed in `ALLOWED_HOSTS` at the top of the file, so it cannot be used as
an open proxy. If you add a feed from a new website, add its host name to that list as well. The free plan allows
100,000 requests a day (each feed load is one request).
If the Worker is ever down, NEXUS falls back to the public proxies automatically.

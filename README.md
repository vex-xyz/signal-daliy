# Signal Daily (vibe coded)

A quiet, fast news reader for **AI, cybersecurity, gadgets, software, tweaks and gaming**.
It's a static site: plain HTML, CSS and JavaScript with no build step and no dependencies.

## Features

- Stories from 18 built-in RSS feeds, grouped by topic, with instant search
- Built-in reader view, plus an option to open the original site instead
- Reading list that keeps article text for offline reading
- Read / unread tracking, with the option to dim or hide read stories
- Light, dark and auto themes; text size and serif/sans choices
- Add or turn off your own RSS/Atom sources
- Keyboard shortcuts: `j`/`k` move, `o` read, `v` original, `s` save, `/` search, `,` settings
- Everything is stored in your browser's `localStorage`; there is no server and no tracking

## How it works

Feeds are converted to JSON by the free [rss2json](https://rss2json.com) service, because browsers
can't read most RSS feeds directly. Article HTML from feeds is untrusted, so it is rebuilt from an
allow-list of tags before it is shown, and a strict Content Security Policy limits what the page can load.

**Note:** rss2json's free tier is rate limited. If you expect heavy traffic, consider running your own
feed proxy and changing the `API` constant at the top of `js/app.js`.

## Customizing

- Built-in sources and topics: the `FEEDS` and `TOPICS` constants at the top of `js/app.js`
- Colors and spacing: the CSS variables at the top of `css/styles.css`

## License

[MIT](LICENSE)

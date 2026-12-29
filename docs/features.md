🏠 [Home](../README.md) › [Help](README.md) › Features

# Features

This page is a tour of everything m3u4me can do.

**On this page:** [Guided setup](#guided-setup) · [Playlists and channels](#playlists-and-channels) · [Sources](#sources) · [Stream mosaics (optional)](#stream-mosaics-optional) · [Channel sync](#channel-sync) · [TV guide (EPG)](#tv-guide-epg) · [Printable channel list](#printable-channel-list) · [Backup & restore](#backup--restore) · [Search and shortcuts](#search-and-shortcuts) · [On your phone](#on-your-phone) · [Look and feel](#look-and-feel)

## Guided setup

The first time you open m3u4me, a short setup walks you through adding your provider and TV guide, an optional password, and your first playlist. Moving from another m3u4me? Restore your backup right from the welcome screen. See [First steps](first-steps.md).

## Playlists and channels

**Multiple playlists.** Add as many playlists as you like. Start empty, or import an [M3U](glossary.md#m3u) or [XSPF](glossary.md#xspf) playlist from a URL or an uploaded file.

**Simple playlist links.** No more typing huge links on your TV. Playlists get a number, so your links look like `http://IP:port/1` for your first playlist, `http://IP:port/2` for the second one, and so on. Each playlist also gets its own TV guide link at `http://IP:port/1/epg`. See [Use it in your TV app](tv-app.md).

**Edit anything in place.** Click a channel's name, stream link, logo or [TVG ID](glossary.md#tvg-id) to change it. Drag channels, categories and playlists to reorder them (a playlist's link stays the same when you move it; on a phone or tablet, tap **Edit** above the list first), and use **Move to…** to put channels in another category. On a phone, tap a channel instead to edit everything about it in one place (see [On your phone](#on-your-phone)).

**Logo editing.** Add, edit or remove your channels' logos.

**More per channel.** Each channel's **⋮** button (on a computer, point at the channel to see it) inserts a new channel above or below it, links it to a source, edits its stream headers, or deletes it. Right-clicking a channel opens the same menu.

**Stream headers.** Some channels only play when your TV app sends a certain referrer or [user agent](glossary.md#user-agent) along with the request. m3u4me keeps these from your source's playlist and writes them into the playlist your TV app loads. Channels that have them show a small **Referrer · UA** tag next to their name. Click the tag, or choose **Stream headers…** in the channel's **⋮** menu (or right-click it), to change or add them. On a phone, they're in the channel's editor (tap the channel). If a synced channel's stream link updates, its headers update with it.

**Bulk actions.** Select several channels to move, delete or hide them all at once, or to find & replace text across them. Hide a whole category from your playlist with one click on its eye button. Hidden channels stay in m3u4me but are left out of the playlist your TV app loads.

**Auto-saving.** You don't need to remember to save your changes or push your playlist. Everything happens instantly, automatically.

**Picks up where you left off.** Each tab opens the playlist, source or TV guide you had open last, even after a reload, so you never land on an empty screen.

**Undo delete.** Deleted a channel by mistake? Hit the **Undo** button that appears at the bottom of your screen (or press `Cmd+Z` / `Ctrl+Z`) and bring it back without a hassle.

**Stream checker (not recommended).**

> [!WARNING]
> m3u4me has a basic stream checker (**Check streams**, above the channel list), but some IPTV providers don't react nicely to any sort of bulk checking. Use it at your own risk!

## Sources

A [channel source](glossary.md#channel-source) is where your channels come from, usually your IPTV provider. Connect your [Xtream Codes](glossary.md#xtream-codes) account, a playlist URL, or an M3U/XSPF file; then browse, search and add channels into any playlist.

**Copy a stream link.** Every channel in a source has a copy button next to its **+** (on a computer, point at the channel to see it). Handy for testing a stream in VLC or another player.

**Their own refresh schedule.** Each source refreshes on its own schedule (every 24 hours unless you change it) and keeps a changelog of what got added, removed or renamed. Uploaded files never refresh. To download a source again right away, or change its settings, use the refresh and pencil buttons next to its name (on a phone, they're under **⋮**).

**Choose which app it downloads as.** If a provider only works with certain apps, choose which app the source downloads as: TiviMate, VLC, Kodi, a browser, or your own [user agent](glossary.md#user-agent). It's under **User agent (optional)** in the source's settings.

**Errors in plain words.** When a download fails, the source tells you why in plain words and what to try, and keeps showing it until a download works. A failed source is retried every 5 minutes. See [Troubleshooting](troubleshooting.md#a-source-says-the-download-failed).

## Stream mosaics (optional)

Turn on **Stream mosaics** in **Settings → Plugins** to combine 2 to 9 channels from your sources into a single multi-view stream (for example, four sports matches side by side) and add it to any playlist.

- **Separate companion service (`m3u4me-mosaic`).** Video encoding and FFmpeg live in an optional companion you install only if you want mosaics, so regular installs stay small and lightweight. Settings walks you through adding it for Docker, the Linux install script (`sudo m3u4me install-mosaic`), or PM2 — and detects it automatically (even if port 8085 is already taken on your server).
- **On-demand streaming.** Mosaics do nothing while nobody is watching. They start when your TV app tunes in, share one stream across multiple TVs watching the same mosaic, and stop automatically a few seconds after the last viewer leaves.
- **Presets and custom grid.** Pick from 10 layouts (side by side, Picture-in-Picture, 2×2, 1 large + 3 side/bottom, 3×2, 3×3…) or switch to **Custom** to drag and resize tiles on a 12×12 snap grid.
- **Switchable audio tracks.** Listen to one tile, mix them, mute, or embed every tile as its own audio track so you can switch which channel you hear straight from your TV remote.
- **Built for low-end hardware.** Defaults to 720p @ 25 fps (with a Lite 540p mode for Raspberry Pis), automatically uses hardware encoding (Intel/AMD VAAPI, Apple VideoToolbox, NVIDIA NVENC, Pi V4L2) when available, and limits how many mosaics can run at once.

## Channel sync

When you add channels from an Xtream Codes or playlist URL source, you can keep them in sync with that source. Your provider changes a stream link or a logo, and your playlist follows along.

- **Choose what updates automatically:** stream link, name, logo and TVG ID. The category is never changed, so your own organisation stays. Choose per selection or per channel, and set your defaults in **Settings → Channel Sync**.
- **Your edits are respected.** If you changed something yourself, the provider's update waits for you to accept or skip it. A small dot marks channels with updates waiting.
- **Lost channels.** Channels that disappear from their source are hidden and marked **Source lost**. If they come back, they're shown again.
- **Sync log.** Every playlist has a **Sync log** that lists what changed and when.
- **Existing channels too.** Channels already in a playlist can be linked with **Link to source**.

Uploaded-file sources can't be synced, because they never refresh.

## TV guide (EPG)

Add [EPG](glossary.md#epg-tv-guide) sources from an XMLTV URL or an Xtream Codes account, each on its own refresh interval (every 12 hours unless you change it).

- **Browse a live programme timeline** in the **EPG** tab, and click a programme for its details.
- **Assign TVG IDs** to your channels so your TV app shows what's on:
  - by hand, with suggestions as you type
  - in bulk, with **Bulk EPG Assignment**, which matches channel names automatically
  - from the guide, by picking a guide channel and assigning it to channels in any playlist
- **Every playlist gets its own guide link,** containing only that playlist's channels.
- **Refresh or edit a guide** with the buttons next to its name (on a phone, under **⋮**).

## Printable channel list

Turn any playlist into a neat A4 channel list PDF, with numbers, logos, names and whether each channel has a TV guide. Choose **Channel list PDF** in the **⋮** menu above the channel list, check the preview, then **Save PDF** and choose **Save as PDF** in the print window.

## Backup & restore

Download everything (playlists, sources, TV guides and settings) as one file from **Settings**, then restore it on the same server or a new one. See [Backup & moving to a new server](backup.md).

## Search and shortcuts

**Global search.** Press `Cmd+K` / `Ctrl+K` to search across every playlist, channel source, and EPG source at once. Results are grouped by where they live, shown as a path like *My Playlists › News › UK*, so you can tell at a glance which playlist and category a channel is in. All searches ignore accents, so typing "stiri" also finds "Știri".

**Keyboard shortcuts.** On a computer, the full list is inside the app, under the keyboard button in the top bar. (Touch-only tablets don't show that button.)

| Shortcut | What it does |
| --- | --- |
| `Cmd+K` / `Ctrl+K` | Open search |
| `Cmd+A` / `Ctrl+A` | Select all channels in the category |
| `Esc` | Clear the selection |
| `Del` | Delete the selected channels |
| `Space` | Hide or show the selected channels |
| `Cmd+Z` / `Ctrl+Z` | Undo the last delete or bulk change |

## On your phone

m3u4me works on your phone's browser too: open the same address you use on your computer. On a phone, the layout changes to fit a small touch screen. Tablets get the computer layout, but held upright, the list of playlists and categories opens over the channels with ☰, like on a phone, so the channels get the whole width. On any touch screen, buttons and rows are bigger, and the list's rename, hide, delete and drag handles stay out of the way until you tap **Edit** above it. On an iPad, choose **Request Mobile Website** in Safari's page menu to get the phone layout instead.

- **Tabs at the bottom.** Home, Playlists, Sources, EPG and Settings sit along the bottom of the screen, in easy reach of your thumb.
- **One bar at the top.** ☰ opens the list where you pick a playlist and category, a source, or a TV guide. The title shows where you are (for a playlist, its name above the category). The magnifying glass searches everything, and **⋮** has everything else you can do on that screen.
- **Tap a channel to edit it.** A panel slides up with everything about the channel: name, stream link, logo, TVG ID (with suggestions as you type), category, whether it's shown in your playlist, stream headers, and its sync settings. Nothing changes until you press **Save**; **✕** or **Cancel** closes it without saving. You can also insert a new channel above or below it, or delete it.
- **Add a channel** with the round **+** button. Fill it in and press **Add**; **Cancel** leaves your playlist untouched.
- **Long-press to select.** Press and hold a channel to select it, then tap others to add them. The bar at the bottom moves, hides or deletes them all at once, and its **⋮** has the rest.
- **Reorder channels.** Choose **Reorder channels** under **⋮**, then drag the handles on the right.
- **Add channels from a source.** Tap channels to select them, then press **Add to playlist** at the bottom. Category and sort are behind the filter button next to the search box.
- **In the ⋮ menu:** the playlist's link and download, the sync log (the **⋮** gets a dot when it has news), find & replace, automatic EPG matching, the stream checker, the channel list PDF and Hide stream URLs; on Sources and EPG, refresh and edit for the open source or guide, and the Sources update log.

## Look and feel

- **Auto, Light or Dark.** Auto (the default) follows your device: the app turns dark when your phone or computer does, and back again.
- **AMOLED black.** Turn it on and the background is pure black whenever the app is dark, for OLED screens. It stays on until you turn it off, even if you switch to Light for a while.
- **Your colour everywhere.** Pick an accent colour and the whole app is coloured from it, background included, the way Android's Material You does it. Even the browser tab's icon matches.
- **Colour style.** Nine ways to build the app's colours from your accent, from calm (**Tonal spot**, the default) to bold (**Vibrant**, **Expressive**, **Fruit salad**) or plain grey (**Monochrome**). Each shows a small preview.
- **Font.** Geist (the default), or your device's own font.
- **Channel logo background colour presets.** Choose between light gray, white, black or transparency. *(Only for previewing. Does not affect the actual logos in the playlist.)*
- **Hide stream URLs.** Useful for sharing screenshots. It's **Hide stream links** in the **⋮** menu above a playlist's channels, and the crossed-out eye button above a source's channels (on a phone, under the top bar's **⋮**).
- **12-hour or 24-hour time.** Pick your preferred clock format for the TV guide.

All of these are in **Settings → Appearance**, except Hide stream URLs.

---

[← Use it in your TV app](tv-app.md) | 🏠 [Help center](README.md) | [Next: Updating →](updating.md)

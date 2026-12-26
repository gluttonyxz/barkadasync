# BarkadaSync

A free, no-sign-up web app for barkadas: a **shared checklist** of what to bring and a **fair bill splitter** that shows exactly who owes who. Everyone opens the same room link and sees live updates.

## Features

- **Rooms with a link or 6-character code.** No accounts. Rooms update live for everyone (every 4 seconds).
- **Shared checklist.** Quantities, categories, assignees, search, filters and a progress bar. Each member's badge shows how many of their items are done.
- **Bill splitter.** Equal splits, down to the centavo (leftover centavos rotate between expenses, so nobody always pays extra).
- **Who owes who.** Shown on every expense, as a per-pair overview, and as the fewest transfers needed to settle up. Mark payments as paid, undo them, see everything add up.
- **Checklist → expense link.** Tap 💰 on an item to log what you spent on it. The item is ticked off automatically.
- **Copy Summary.** One text recap (expenses, who owes who, payments, checklist) to paste in the group chat.
- Add/remove members, rename the room, works on phones, can be added to the home screen.

## Tech

Plain HTML + Bootstrap + JavaScript on the front end, and a single PHP file (`api.php`) on the back end. Each room is one JSON file in `data/`. There is no database.

```
index.html          home page (create / join a room)
room.html           the room page
api.php             the whole backend
assets/js/app.js    all the front-end logic
assets/css/         styles
data/               one JSON file per room (created automatically, not committed to git)
```

## Run it on your computer

You need **PHP 7.4 or newer** (tested on 8.3).

- **Laragon / XAMPP:** put the folder in `www` (Laragon) or `htdocs` (XAMPP), start Apache, open `http://localhost/barkadasync`.
- **Or with just PHP:** open a terminal in this folder and run
  ```
  php -S localhost:8000
  ```
  then open `http://localhost:8000`.

To let phones on the same Wi-Fi join, run `php -S 0.0.0.0:8000` and open `http://YOUR-PC-IP:8000` (find your IP with `ipconfig`).

## Publish it so anyone can use it

> **GitHub Pages will NOT work for this app.** GitHub Pages only hosts static files and cannot run PHP, so rooms could never be saved. Use GitHub to store and share your code, and host the app on a PHP host.

**Option 1: any PHP web host (easiest).** Free and paid hosts that support PHP (for example InfinityFree, Hostinger, or any cPanel host) all work:

1. Upload every file in this folder (File Manager or FTP) to the site's web folder (usually `htdocs` or `public_html`).
2. Make sure the `data/` folder is **writable** (permissions `755` or `775`, or `777` if the host needs it).
3. Turn on HTTPS (most hosts offer a free certificate).
4. Open your site, create a room, add an item and an expense. If that works, you're live.

**Option 2: a VPS** (Nginx/Apache + PHP-FPM). With Nginx, block the data folder:
```
location /data/ { deny all; }
```

**Be careful with hosts that reset their disk** (many free "container" platforms wipe files on every restart or deploy). Rooms are stored as files, so on those hosts rooms would disappear. Pick a host with a persistent disk.

If you ever want to host it on GitHub Pages or a similar static host, the back end would have to move to a hosted database service (like Firebase or Supabase). That is a bigger change, and not needed for a normal PHP host.

## Settings

At the top of `api.php`:

| Setting | Default | Meaning |
|---|---|---|
| `MAX_MEMBERS` | 30 | members per room |
| `MAX_ITEMS` | 300 | checklist items per room |
| `MAX_EXPENSES` | 300 | expenses per room |
| `MAX_PAYMENTS` | 600 | payments per room |
| `MAX_AMOUNT` | 10,000,000 | largest single expense or payment |
| `MAX_ROOMS` | 5000 | rooms the server keeps |
| `ROOM_KEEP_DAYS` | 180 | rooms nobody opens for this long are deleted |

Built-in protections: per-IP rate limits (room creation, edits, and wrong-code guessing), input cleaning, file locking so simultaneous edits never overwrite each other, and a safe write that restores the old data if saving fails.

## Privacy notes

Rooms have no passwords. **Anyone who has the link or code can view and edit that room**, and the home page says so. Don't put sensitive information in rooms. The `.gitignore` keeps real room files (`data/room_*.json`) out of git, so your users' data never ends up on GitHub.

## Optional hardening (Apache)

If your host allows it, you can add these headers in a root `.htaccess`:

```apache
<IfModule mod_headers.c>
    Header always set X-Content-Type-Options "nosniff"
    Header always set X-Frame-Options "SAMEORIGIN"
    Header always set Referrer-Policy "strict-origin-when-cross-origin"
</IfModule>
```

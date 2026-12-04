# Packet Tracer Batch Rename

A browser-based tool for changing the saved user name across multiple Cisco
Packet Tracer activity files (`.pka`) while preserving saved progress. Select
your files, enter a name, and download the updated activities individually or
together as a ZIP.

**For educational use only.** Use this tool with activities you own or have
permission to edit. Follow your instructor's submQission and attribution rules.

## Try it

[pka.dp.gripe](https://pka.dp.gripe/)

## Use it

1. Enter the new user name. The name field shows `Guest` as a placeholder.
2. Choose or drag in the `.pka` files.
3. Select **Generate activities**.
4. Download the updated files. Individual results end in `-renamed.pka`. If
   multiple files succeed, you can download them together as a ZIP.

A batch accepts up to 20 files, 16 MiB per file, and 64 MiB total. The browser
caps the expanded size at 48 MiB per activity. A damaged or unsupported file
gets its own error and the batch continues.

## Run locally

From the repository root, run:

```bash
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Open [http://127.0.0.1:8080/](http://127.0.0.1:8080/) in a current browser.
The Python server is for local testing.

## Self-host

Serve the contents of [`dist/`](dist/) from a read-only directory on an HTTPS
static web server. The site works at the root of a domain or in a subdirectory.
All JavaScript dependencies are bundled, so publishing the site requires only
copying the static files.

For Nginx, [`nginx-location.conf`](nginx-location.conf) shows how to serve the app
under `/pka/`. Copy the contents of `dist/` to `/var/www/pka-renamer/` and add
the example location inside your HTTPS server block. Run `nginx -t` before
reloading Nginx.

## How it handles files

A Web Worker reads the selected files, updates the user profile, and generates
the new activities entirely in the browser. The server serves static assets
only. The included Nginx configuration permits GET and HEAD and applies a
content security policy that blocks outbound connections and form submissions.

The tool changes the saved profile in the current activity. The network
configuration, assessment data, and initial and answer networks are preserved.
The app verifies that the generated file decodes to the expected activity data
before making it available for download.

On browsers with a native save picker, the app suggests the complete filename
and extension. Other browsers can use the service worker or a named
browser-generated download.

## Credits

- Twofish implementation from [twofish-ts 1.0.2](https://github.com/gliese1337/twofish).
  [MIT notice](dist/vendor/LICENSE-twofish.txt)
- ZIP creation with [fflate 0.8.3](https://github.com/101arrowz/fflate).
  [MIT license](dist/vendor/LICENSE-fflate.txt)
- File format reference from [Packet Tracer PKT Format](https://github.com/aacanadaa/packet-tracer-pkt-format/blob/main/FORMAT.md).

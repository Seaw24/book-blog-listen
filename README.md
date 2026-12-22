# Listen

A Home Screen web app that turns PDFs into audio you can play offline.

- Upload a PDF in the app. It goes to the private `pdf-listen-data` repo, where GitHub Actions cuts site UI (sidebars, nav, like counts), reads every line, and makes an MP3 with a free voice (Kokoro). Diagrams are cropped out of the pages.
- Open the app again and it saves the audio, text and diagrams on the phone (IndexedDB). From then on it plays offline, with the screen locked, and remembers where you stopped.
- Long books convert in parallel parts but show up as one book: it plays straight through, with one progress bar, one saved spot, a chapter list from the book's headings, and part 1 playable while the rest convert.
- Library with your own folders plus automatic In progress and Finished shelves, a mini player, a Now Playing screen with Player and Text tabs, 0.5x to 3x speed and a sleep timer. The layout follows BookPlayer's design (written from scratch here, no BookPlayer code).
- This repo (book-blog-listen) only holds the app code. Your files and token never go here.

Install: open the GitHub Pages link in Safari, Share, Add to Home Screen. Then tap the gear and paste a fine-grained token that can read and write `pdf-listen-data` (Contents read/write, Actions read).

Releasing: bump APP_VERSION in app.js, the cache name in sw.js and the number in version.json together. Phones on version 12 or later check version.json at launch and update themselves.

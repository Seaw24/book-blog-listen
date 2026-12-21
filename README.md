# Listen

A Home Screen web app that turns PDFs into audio you can play offline.

- Upload a PDF in the app. It goes to the private `pdf-listen-data` repo, where GitHub Actions cuts site UI (sidebars, nav, like counts), reads every line, and makes an MP3 with a free voice (Kokoro). Diagrams are cropped out of the pages.
- Open the app again and it saves the audio, text and diagrams on the phone (IndexedDB). From then on it plays offline, with the screen locked, and remembers where you stopped.
- This repo (book-blog-listen) only holds the app code. Your files and token never go here.

Install: open the GitHub Pages link in Safari, Share, Add to Home Screen. Then tap the gear and paste a fine-grained token that can read and write `pdf-listen-data` (Contents read/write, Actions read).

# Talking Pages reader

The read-along reader from [Talking Pages](https://github.com/togetherings/talking-pages) 0.2.0 (MIT, see
`LICENSE`; fonts under the SIL Open Font License, see `fonts/`). Calibre-Web opens it with
`index.html?book=<the book's folder>`, where the folder is `/readalong/<book id>/book/`: the files inside the book's
EPUB (see `cps/readalong.py`).

Don't change these files here. To update them, run `scripts/update-talking-pages-reader.sh <version>`.

# TweetDL

A Chrome extension that captures posts from X exactly as they look on screen:

- **GIF posts** become an animated GIF of the whole post
- **Video posts** become an MP4 of the whole post, sized to fit within a limit you pick (6 MB by default).
- **Any post** can be saved as a plain screenshot, or you can save just its attached GIF or video.

On a Mac it can also add everything it saves to Apple Photos, if you're that type of hoarder. Optional, ofc.

## Install

1. Download this repo (Code → Download ZIP, then unzip it) and put it somewhere permanent.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the `extension` folder.
3. (optional, macOS only), if you want captures to automatically save to your Photos library instead of Downloads: run `photos-helper/install.sh` in Terminal. Use `photos-helper/uninstall.sh` to uninstall the helper. 

Chrome warns that the extension can "read and change all your data on all websites". It needs that to take a screenshot from the share menu without a click on the toolbar icon. The code only runs on x.com and twitter.com (have your agent audit this claim!)

## Use

Click the share button on any X post:

- **Quick Capture**: saves the post as a GIF or MP4 using your default settings.
- **Save GIF/Video**: saves the post's own media (GIFs come out as real .gif files).
- **Screenshot**: saves a PNG of the post.
- **Options**: opens a pane where you can change the size, compression and file size limit before saving.

If you notice captures coming out blurry, play with the scaling and compression settings.

See [DEVELOPMENT.md](DEVELOPMENT.md) for how it works and how to run the tests.

## License

[MIT](LICENSE)

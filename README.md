# TweetDL

A Chrome extension that saves posts from X exactly as they look on screen:

- **GIF posts** become an animated GIF of the whole post
- **Video posts** become an MP4 of the whole post, sized to fit within a limit you pick (6 MB by default).
- **Any post** can be saved as a plain screenshot, or you can save just its original GIF or video.

On a Mac it can also add everything it saves to Apple Photos and move the downloaded file to the Trash.

## Install

1. Download this repo (Code → Download ZIP, then unzip it) and put it somewhere permanent.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the `extension` folder.
3. macOS only, if you want saves to go to Photos: run `photos-helper/install.sh` in Terminal (needs Xcode or the Command Line Tools). Skip this and the extension just saves to Downloads.

Chrome warns that the extension can "read and change all your data on all websites". It needs that to take a screenshot from the share menu without a click on the toolbar icon. The code only runs on x.com and twitter.com (have your agent audit this claim!)

## Use

Click the share button on any X post:

- **Quick Capture**: saves the post as a GIF or MP4 using your default settings.
- **Save GIF/Video**: saves the post's own media (GIFs come out as real .gif files).
- **Screenshot**: saves a PNG of the post.
- **Options**: opens a preview where you can change the size, compression and file size limit before saving.

### Add to Photos

Needs the helper from install step 3. Once that's installed, everything you save goes to Photos automatically. You can turn this off in the extension's settings. The first time, macOS asks you to allow access. It uses macOS's "add only" Photos access, so it can't see, change or delete anything already in your library. To remove the helper, run `photos-helper/uninstall.sh`.

See [DEVELOPMENT.md](DEVELOPMENT.md) for how it works and how to run the tests.

## License

[MIT](LICENSE)

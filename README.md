# TweetDL

A Chrome extension (also works in Arc and other Chromium browsers) that saves posts from X exactly as they look on screen:

- **GIF posts** become an animated GIF of the whole post: text, avatar, rounded corners and all.
- **Video posts** become an MP4 of the whole post, with the original sound, sized to fit under a limit you pick (6 MB by default).
- **Any post** can be saved as a plain screenshot, or you can save just its original GIF or video.

On a Mac it can also add everything it saves to Apple Photos and move the downloaded file to the Trash.

## Install

1. Download this repo (Code → Download ZIP, then unzip it) and put it somewhere permanent.
2. Open `chrome://extensions` (or `arc://extensions`), turn on **Developer mode**, click **Load unpacked**, and pick the `extension` folder.
3. Optional, macOS only: to send saves to Photos, run `photos-helper/install.sh` in Terminal (needs Xcode or the Command Line Tools). The first time you save something, macOS asks to let "TweetDL Photos" add to Photos and read your Downloads folder.

Chrome warns that the extension can "read and change all your data on all websites". It needs that to take a screenshot from the share menu without a click on the toolbar icon. The code only runs on x.com and twitter.com.

## Use

Open the share menu (the arrow icon) on any post on X:

- **Quick Capture**: saves the post as a GIF or MP4 using your default settings.
- **Save GIF / Save Video**: saves the post's own media (GIFs come out as real .gif files).
- **Screenshot**: saves a PNG of the post.
- **Options**: opens a preview where you can change the size, compression and file size limit before saving.

A small pill at the bottom of the screen shows progress. You can change the defaults on the settings page (right-click the toolbar icon → Options). You can also open a post and click the toolbar icon, or press Alt+Shift+G.

### Add to Photos

On by default, and it only does anything once the helper is installed. It uses macOS's "add only" Photos access, so it can't see, change or delete anything already in your library. Files go in through Apple's own API. The download only moves to the Trash after Photos confirms the import. If anything goes wrong, the file stays in Downloads. To remove the helper, run `photos-helper/uninstall.sh`.

See [DEVELOPMENT.md](DEVELOPMENT.md) for how it works and how to run the tests.

## License

[MIT](LICENSE)

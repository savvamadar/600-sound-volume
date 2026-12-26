# 600% Sound Volume

![](screenshots/screenshot.jpg)

# Download

* [Release](https://addons.mozilla.org/en-US/firefox/addon/600-sound-volume-fixed/)
* [Github](https://github.com/savvamadar/600-sound-volume)

# Details

Supports Firefox for desktop and Firefox for Android 142 or newer. On Android,
open the extension from Firefox's **Add-ons** menu.

The slider works relative to the player's volume. 100% leaves it alone,
500% gives you 5× gain and 1000% gives you 10×. If the sound distorts,
turn the slider down. Players that restrict audio access are limited to 0–100%.

Use **−** and **+** for 1% steps. On desktop, you can also scroll over the
slider or use the arrow keys. Select a tab in the audio list to switch to it,
even if it's in another window. Private and regular windows have separate lists.

## Claims 

The original author is 1fexd: [Original](https://github.com/1fexd/600-sound-volume/releases)

But the addon was in a very broken state so I have taken it upon myself (with the removal of the [offending addon](https://addons.mozilla.org/en-US/firefox/addon/600-sound-volume/privacy/) proving the original authors claims) to fix it.


* [Privacy policy (archived)](https://archive.vn/yCuC5)

```
"600% Sound Volume" does not collect any data of any kind.

"600% Sound Volume" has no home server.
"600% Sound Volume" doesn't embed any kind of analytic hooks in its code.
"600% Sound Volume" accept donations or any other form of financing.

The only thing the "600% Sound Volume" does is sometimes (very rare) opens Aliexpress advertising frame to get extra cash for development and support.

The project is currently hosted on github.com, which is owned by GitHub Inc. (now a subsidiary of Microsoft Corporation), and thus is unrelated to "600% Sound Volume".

That is all.
```

## Actual behavior of the offending addon

* The extension fetches a list of domains where an ad-banner will be inserted
  from `https://ad.resourcefulman.net/banner/ad-locations.txt`
* When the user navigates to a page whose domain is present in the fetched ad-location list, the extension fetches an
  ad-banner from `https://ad.resourcefulman.net/banner?ref={DOMAIN}`
* The extension injects an iframe containing the ad-banner into the page
    * Only at this point user consent is honored, and the banner is only shown if the user permits it in the extensions
      settings, but this still contradicts the authors privacy claims.


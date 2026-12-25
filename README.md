<div align="center">

# Gods Eye View for Android

**The live world on your phone: planes, ships, weather, earthquakes and public cameras on a 3D globe.**

**[Download the app](https://github.com/Raccoon43/Gods-Eye-View/releases/latest)** · Android 7 or newer · starts without an account or a key

<img src="docs/media/android/tour.webp" width="32%" alt="Clip: flying to Tokyo, tapping a plane and opening its flight details">
<img src="docs/media/android/flight-card.webp" width="32%" alt="Flight details with route, progress, altitude, speed and wind">
<img src="docs/media/android/ships.webp" width="32%" alt="Cargo ships and tankers in the English Channel, live">

<img src="docs/media/android/wind.webp" width="32%" alt="Moving wind lines over the North Atlantic">
<img src="docs/media/android/earthquakes.webp" width="32%" alt="Recent earthquakes around the Pacific with their strength">
<img src="docs/media/android/layers.webp" width="32%" alt="The list of data layers with their on and off buttons">

</div>

> [!IMPORTANT]
> This is an unofficial port of
> [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) by Bilawal Sidhu
> and its contributors. It is not made, endorsed or supported by them or by
> Halfpixel.

## What it does

- **Planes.** See the flights around the place you look at. Tap one to follow it
  and read its flight number, airline, route and progress, an estimate of the
  time left, a photo, and readings from altitude and speed to wind and squawk.
- **Ships, buses and trains.** Live ships with name, type and speed. Public
  transport and bike share in cities that publish their data.
- **Weather.** Wind, rain radar, clouds, lightning and tropical storms.
- **Earth and space.** Earthquakes, fires, disaster alerts, satellites and
  rocket launches.
- **Cameras and radio.** Public cameras and radio stations, placed on the map.
- **An assistant.** Tell it to fly somewhere, to switch a layer on, or ask about
  what you see.
- **Other looks.** Old monitor, night vision, thermal, anime, black and white.
- **12 languages.**

## What is different from the original

- **It runs on the phone alone.** The original runs in a browser on a computer,
  with a small server beside it. This app asks the public sources directly.
- **It is laid out for a phone,** with tabs at the bottom and sheets that slide
  up.
- **It has the flight card** you see above.
- **You can chat with your ChatGPT account.** Typed chat works after a sign-in,
  without an API key.
- **Your keys and sign-ins stay on the phone,** encrypted. They are not part of
  the app file.

## Install

1. On your phone, download the APK file from the
   [latest release](https://github.com/Raccoon43/Gods-Eye-View/releases/latest)
   and open it.
2. Allow your browser to install apps when Android asks. Android may warn that it
   does not know the developer, because the app is not in the Play Store.

To update, open the newer APK the same way. Your keys and sign-ins stay.

## Keys are optional

Most layers need nothing. These add more, and you enter them in the app with the
⚡ button at the top right:

| You want | You need |
| --- | --- |
| Typed chat | A ChatGPT sign-in, or an OpenAI or Gemini API key |
| Voice | An OpenAI or Gemini API key |
| Photorealistic 3D cities | A Google Maps key or a Cesium ion token |
| Street photos | A Mapillary token |
| Live traffic colors | A TomTom key |
| Active fires from NASA | A NASA FIRMS key |
| More ships | An AISStream key |

Google Maps, OpenAI and Gemini can charge you for use.

## Good to know

- It is developed and tested on one phone, a Galaxy S25 Ultra. Other phones are
  untested.
- The flight card shows in portrait only. Routes are looked up by flight number,
  and many aircraft have no free photo.
- Many layers cover only the places that publish data. Satellite clouds start
  with North America; choose Global in the layer for the rest.
- The app shows things, not people. It has no search for persons and no face
  recognition, and it does not show who owns an aircraft.
- Data can be late, incomplete or wrong. Do not use it for navigation, in an
  emergency, or for medical or investment decisions.

## Build it yourself

You need Node.js 24, JDK 21 and the Android SDK 36.

```sh
npm ci
./scripts/mobile/build-apk.sh
```

[docs/MOBILE.md](docs/MOBILE.md) explains the build, the sign-in, the flight card
and the permissions.

## Credits and license

- The app is built on
  [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view) by Bilawal Sidhu
  and its contributors. Its README, for the browser version, is kept in
  [docs/ORIGINAL-README.md](docs/ORIGINAL-README.md).
- The Android base is the work of Razwerkz. The tab layout builds on a proposal
  by blearymoth.
- The code is under the [MIT License](LICENSE). Data, maps and photos belong to
  their providers and have their own terms: [DATA_SOURCES.md](DATA_SOURCES.md),
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- The pictures show this app with live data on 25 December 2026. Map: Esri and
  Cesium ion. Aircraft photo in the clip:
  [JA90AN at Haneda](https://commons.wikimedia.org/wiki/File:JA90AN_@_HND,_2021-10-28.jpg)
  by Steven Byles, [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/).

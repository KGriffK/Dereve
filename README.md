# Dereve

A machine for getting lost.

Dereve points you at a real place within 45 minutes of where you are standing. It is a toy in the spirit of Randonautica, built on the *dérive* (the "drift") from psychogeography and the Situationist International. Its inner workings borrow from three older ideas:

- **The I Ching.** Every drift is a three-coin cast. Six lines make a hexagram, and the hexagram chooses the direction, the kind of place and how far you go.
- **Jung.** The question you hold (or the drawing you make, or your silence) is treated as a way in to the unconscious, in the manner of active imagination. Synchronicity is the whole bet: the place you arrive at may mean something to you.
- **Oblique Strategies** (Brian Eno and Peter Schmidt). Each drift draws a single lateral prompt for the walk and a question for the arrival. The prompts in this project are original. None are copied from the deck.

It runs entirely in the browser. There is no server, no account and no API key.

## How it works

1. **Where are you, roughly?** Press "find me", or touch the map. When you are done, the section folds away. On a phone the page eases down to the next one. Press "edit" to reopen any folded section.
2. **What's on your mind?** Pick one. Pressing Enter, the `>` button, or choosing a suggestion all mean "carry on", and the section folds away:
   - **a question:** write a few words, or none. Compass words (`north`, `southwest`) set a direction. `far` and `near` change the distance. A lexicon maps words and feelings to kinds of place (`loss` leads to water, `home` to somewhere held and round, `avoid` to a threshold). Symbols and ASCII marks also work and simply change the seed.
     - A single row of suggestions sits under the box. Press "others" for a fresh row. They mix plain prompts, Shakespeare fragments, occult and alchemical terms, bureaucratic phrases, shapes and typographic marks.
   - **a drawing:** draw anything in the box, then press `>`. The top is north. The side the ink leans toward sets the direction, the amount of ink sets the distance, and a closed loop asks for somewhere held and round.
   - **silence:** no input, press `>`. The clock seeds the coins.
3. **How far shall we wander?** On foot or by bike, up to 45 minutes. The straight-line limit is 70% of the travel distance to allow for winding streets. Dereve never picks anything closer than 30% of the limit. A faint ring on the map previews the reach.
4. **Drift.** Your input seeds a cast of three coins per line, six times. Anything you specified yourself (a compass word, a drawn direction, a kind of place) wins. The hexagram fills in the rest:
   - **Direction:** the upper trigram's compass direction in the "Later Heaven" arrangement (Water north, Mountain north-east, Thunder east, Wind south-east, Fire south, Earth south-west, Lake west, Heaven north-west).
   - **Kind of place:** the two trigrams each suggest one (Water: something damp, Mountain: something old, Wind: a threshold, and so on).
   - **Distance:** more moving lines mean further.
   - If any lines are moving, a second hexagram appears showing what the first is becoming.
5. **The place.** Dereve asks OpenStreetMap (through the Overpass API) for matching places near the chosen point, then picks among the best:
   - Candidates on a motorway, trunk, primary or secondary road are dropped. So are candidates within 60 m of a motorway or trunk road, and any whose straight line from you crosses one.
   - The rest are ranked. Points for history, water, nature and parks, viewpoints and art, libraries and places of worship, quiet streets and paths, plain houses, and a name. Shops and cafés are not excluded, only slightly less favoured. Candidates are also nudged up if they involve a climb or descent of 10 m or more (heights from Open-Meteo).
   - Graveyards, memorials and the like are allowed.
   - If nothing of the hexagram's kind is found, Dereve tries "something of interest", then an ordinary house or side street, then a bare coordinate.
   - The result says why it was chosen, for example "Chosen for some history, water, a climb of about 20 m, no motorway in the way."
6. **Take it to a map.** The result view has the map buttons directly under the place. Open the destination in Google Maps, Apple Maps or OpenStreetMap, optionally with directions. Dereve picks destinations. Your map app picks the actual route, though the Google link asks it to avoid highways. You can also copy the coordinates or use your device's share sheet. "somewhere else" casts again, and "change the question" goes back to the setup.
7. **After you go.** Write a note and keep the drift. Wanderings are stored in your browser's local storage only. You can forget any of them, or all of them.

## The map

The map is deliberately plain, since most people will hand the destination to their own map app. It uses OpenStreetMap's standard tiles, muted with a light desaturating filter so the extra layers stand out. Your position pulses, your reach shows as a faint dashed ring, and the route to your destination is a slowly moving dotted line to an orange marker.

Two light layers sit on top, each with a toggle and legend in the top right:

- **Bike lanes and trails.** Dedicated cycleways and roads with a marked cycle lane or track are drawn as thin blue lines. Walking trails (paths, tracks, bridleways and park footways, but not sidewalks or crossings) are thin green dotted lines. A road with a bike lane is drawn along its whole length, since OpenStreetMap does not say which side the lane is on.
- **Shared places.** Libraries (including little free libraries), parks, gardens and nature reserves, museums, galleries and theatres, fountains, drinking water and viewpoints, and community centres, markets and playgrounds appear as small coloured dots. Hover or tap one for its name.

The same input from the same corner of the city gives the same cast. "somewhere else" changes the salt and casts again.

The hexagram numbers follow the traditional King Wen sequence. A few names are softened (for example "Weariness" and "Falling Away" in place of the usual "Oppression" and "Splitting Apart"). The one-line readings are short original paraphrases, not quotations from any translation.

## Run it

It is static HTML, CSS and JavaScript with no build step. Browsers only allow geolocation on `https` or `localhost`, so serve the folder rather than opening the file:

```sh
cd Dereve
python3 -m http.server 8000
# open http://localhost:8000
```

## Put it on GitHub

```sh
cd Dereve
git init
git add .
git commit -m "first drift"
git branch -M main
git remote add origin git@github.com:YOUR-NAME/dereve.git
git push -u origin main
```

Then in the repository go to Settings, Pages, and publish from the `main` branch root. GitHub gives you an `https` address, so geolocation works. Update the "Source on GitHub" link in `index.html` to your repository.

## Privacy and fair use

- Your location stays in the page. It is not stored.
- Journal entries (destination, note, date) are saved in this browser's local storage and never leave it.
- Overpass (the place directory) receives the coordinates of the area around you (for the shared places layer and to check for motorways) and around the target point. That reveals your approximate region to the Overpass server.
- Open-Meteo (heights) receives your position rounded to about 100 m, plus up to ten candidate coordinates. See https://open-meteo.com/en/docs/elevation-api.
- The map uses OpenStreetMap's public tile server (`TILE_URL` in `app.js`), which is meant for light use. Their policy is at https://operations.osmfoundation.org/policies/tiles/. If the app gets busy, switch to a provider that suits the traffic and update the attribution.
- Overpass public servers are shared. Be gentle with them: see https://wiki.openstreetmap.org/wiki/Overpass_API.
- Leaflet is loaded from unpkg without a pinned integrity hash. For a production deployment, vendor the files or add `integrity` attributes.

## Safety

The map is a suggestion, and the law is not. Do not trespass, mind the traffic, tell someone where you are going, and turn back if it stops feeling good. Results come from OpenStreetMap data, which can be wrong or out of date. Avoiding motorways is a best effort from that data and does not guarantee a safe or lawful route.

## Ideas for later

- Draw directly on the map instead of in the box.
- Export a drift as a printable card.
- Transit mode using a routing API.
- Shareable seed links.
- Route waypoints so the walk itself favours side streets and nature.

## License

MIT. See `LICENSE`.

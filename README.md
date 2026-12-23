# Street Henge

**[fratrik.com/street-henge](https://fratrik.com/street-henge/)**

Twice a year the sunset lines up with Manhattan's street grid, and people call it
Manhattanhenge. Street Henge finds the same moment for any street: click one, and see when
the sun or moon next rises or sets straight down it. Some streets never align. For those, it
says so and shows the closest the sun gets.

![Street Henge](assets/preview.png)

## How it works

It's a static page with no build step, no server and no API keys. The dates are worked out in
the browser, by hand-written solar and lunar math in `src/sunalign.js` and `src/moonalign.js`.
The tests check that math against two independent astronomy libraries,
[pvlib](https://pvlib-python.readthedocs.io/) and [PyEphem](https://rhodesmill.org/pyephem/).

Two moments are given for each sunrise and sunset:

- **First or last glimpse:** the usual sunrise or sunset, when only the sun's top edge shows.
- **Whole sun showing:** the full disk sits just above the horizon.

Both assume a flat, open horizon. Hills and buildings will shift or block the view. A raised
skyline moves summer dates closer to the solstice. For example, the American Museum of Natural
History's "full sun" Manhattanhenge dates for 2026 were May 29 and July 11, while a flat
horizon gives May 27 and July 15.

## Data sources

| For | Service |
|---|---|
| Map images | [OpenStreetMap](https://www.openstreetmap.org/copyright) |
| Street shapes, nearby street names | [OpenFreeMap](https://openfreemap.org/), then Overpass and Nominatim if it has no answer |
| Search suggestions | [Photon](https://photon.komoot.io/) |
| Pressing Search | US Census geocoder for street addresses, then Photon, then Nominatim |

These are free shared services. If you run your own busy copy, please check their usage
policies or host your own.

## Links

The address bar holds the current selection, so any result can be shared:

- `?at=35.9134,-79.0548&z=15`: a clicked street, looked up again when opened
- `?p1=35.913,-79.055&p2=35.914,-79.052`: two points placed by hand, no lookup needed
- `?debug`: show the street lookup log

A link always shows the 12 months from the day it's opened.

## Run it

```
python3 serve.py
```

Then open http://127.0.0.1:8000/

## Test it

Needs [uv](https://docs.astral.sh/uv/) and Node.

```
uv run pytest
```

## Deploy it

Upload `index.html`, `src/` and `assets/` to any static host, with `Cache-Control: no-cache`
so a visitor never runs a new page with old modules. The link preview tags in `index.html`
hold absolute URLs, so change those for your own copy. The preview image is rendered with
`rsvg-convert -w 1200 -h 630 assets/preview.svg -o assets/preview.png`.

## License

The code is [MIT](LICENSE). The map data, including the sample tile in `tests/`, is
© OpenStreetMap contributors under the [ODbL](https://www.openstreetmap.org/copyright),
in the [OpenMapTiles](https://openmaptiles.org/) schema.

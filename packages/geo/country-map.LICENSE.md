# Country map data

The generated `country-map.json` uses country names, centroids and currencies from [world-countries](https://github.com/mledoze/countries) under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The derived data is also available under that license.

Geographic extents are derived from [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/), public-domain geography distributed in [world-atlas](https://github.com/topojson/world-atlas). Extents are generalized display bounds and only approximate a country's actual border.

Regenerate the data from the pinned source packages with `node scripts/generate-country-map.mjs`.

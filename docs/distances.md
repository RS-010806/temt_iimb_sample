# How TEMT measures distance, mode by mode

ISO 14083 asks for the type of distance behind every transport leg. TEMT records it on each leg (the "distance
basis" in every report) and uses the shortest feasible distance (SFD) for road, rail, inland waterway and sea, and
the great-circle distance (GCD) plus 95 km for air, as the GLEC Framework v3.3 requires.

A distance the user enters (trip sheet, GPS, e-way bill) always replaces the calculated one, and the leg is recorded
as "actual distance, entered by the user".

| Mode | Method | Tested against | Result |
| --- | --- | --- | --- |
| Road (FTL, PTL legs, first and last mile) | Measured road routes between 268 hubs, kept within India, applied to the two places | OSRM road routes on OpenStreetMap: 5,676 pairs of test cities away from the borders; 57 pairs near the borders, routed inside India | Half within 1.3%, 90% within 5%, 97% within 10%; near the borders, half within 2.1% |
| Rail | Shortest path on the Indian Railways network (11,743 FOIS stations, sidings and terminals) | FOIS freight calculator, 7 routes; Indian Railways timetable, 16 routes | 2.4% apart on average (worst 4.3%); 3.3% on average |
| Air | Great-circle distance between the airports + 95 km | GLEC v3.3 definition | Exact by definition |
| Sea | Shortest open-water route between ports | NGA Pub. 151 *Distances Between Ports*, 37 voyages | Half within 2.6%, 32 of 37 within 5% |
| Inland waterway | Along the National Waterway, matched to IWAI's published distances | IWAI | Exact at IWAI's published points |
| Multimodal chain | Each leg by its own mode, as above | | |

## Road

1. **Hubs.** 268 cities from GeoNames (population 20,000 or more), taken largest first and kept when at least 80 km
   from every hub already taken. They cover every state; islands are left out.
2. **Road distance between every pair of hubs** (35,778 pairs): the route on OpenStreetMap's road network from the
   OSRM routing engine (car profile).
3. **Kept within India.** OSRM's shortest route between some Indian cities crosses Nepal (Patna to Siliguri) or
   Bangladesh (Kolkata to Agartala), which Indian lorries do not do. Every hub pair whose straight line passes within
   60 km of another country (Natural Earth 1:50m borders; 10,176 pairs) is rebuilt from legs checked to stay in
   India: the 321 such pairs up to 300 km apart were routed with their full track, and a track entering another
   country for 5 km or more was replaced by the route through Indian waypoints (Siliguri, Guwahati, Jowai, Purnia
   and others). Longer pairs take the shortest chain of these legs and of the pairs away from the borders. Delhi to
   Guwahati, for example, is 1,822 km along the East–West corridor through Gorakhpur, Darbhanga and Siliguri, where
   OSRM's own route (1,778 km) cuts through Nepal; Kolkata to Agartala is 1,521 km through Siliguri and Guwahati,
   where OSRM's route (422 km) crosses Bangladesh.
4. **A trip between any two places** (city, locality, six-digit PIN code): the ratio of road distance to straight-line
   distance is read from the three hubs nearest each end (nine hub pairs, weighted by closeness) and applied to the
   straight-line distance between the two places. A trip to or from the North-East is measured through the Siliguri
   corridor. A place more than 150 km from every hub (an island, a place abroad) uses 1.22 times the straight line.

Data: `packages/calculator/src/v2/road-hubs.ts`, built by `scripts/build-road-data.py`; method:
`roadDistanceKm` in `packages/calculator/src/v2/geo.ts`. Road data © OpenStreetMap contributors (ODbL).

**Test.** Two sets of 80 test cities, picked at random state by state and at least 40 km apart, compared pair by pair
with their OSRM road distance (the hubs' own routes are not used as answers). 5,676 pairs away from the borders:

| Trip length | Pairs | Half within | 90% within | Within 5% |
| --- | --- | --- | --- | --- |
| All | 5,676 | 1.3% | 5.0% | 90% |
| Over 800 km | 4,095 | 1.0% | 3.1% | 98% |
| 300–800 km | 1,220 | 2.1% | 7.7% | 78% |
| Under 300 km | 361 | 5.7% | 15.1% | 47% |

**Near the borders.** From the test pairs that pass within 60 km of another country, 30 per set were drawn at random
and routed inside India the same way as the hubs (full track checked, Indian waypoints where needed). 57 of the 60
have such a route; the other 3, all ending in Tripura, are left out.

| Pairs near a border | Half within | Within 5% | Within 10% |
| --- | --- | --- | --- |
| TEMT, 57 pairs | 2.1% | 39 | 50 |
| Previous model (straight line × 1.22) | 9.0% | 18 | 32 |

On average TEMT is 0.6% shorter than the route. The previous model (straight line × 1.22) had half within 3.7% and
64% within 5% on the same pairs. Short trips in hills (Uttarakhand, Ladakh, the North-East) are the hardest; for
them the e-way bill distance, which the consignor declares, is the better figure.

## Rail

Stations, goods sheds, private sidings, container depots and port railheads follow the FOIS station master
(11,743 points). The track network is rebuilt from the stops of scheduled trains (datameet, CC0), with FOIS's own
coordinates for points opened since. A siding or depot without its own location is measured from the station that
serves it, as FOIS charges its traffic. The distance is the shortest path over the network (Dijkstra).

| Check | Routes | Average gap | Worst |
| --- | --- | --- | --- |
| FOIS freight calculator (RailSAHAY, "Route (Rationalized) Distance"), November 2026 | 7 | 2.4% | 4.3% |
| Indian Railways timetable distances | 16 | 3.3% | 8.9% (Secunderabad–Chennai) |

Built and checked by `scripts/build-rail-data.py`.

## Air

Great-circle distance between the two airports (haversine formula, mean Earth radius 6,371.0088 km), plus the GLEC
Framework v3.3 allowance of 95 km for routing and holding on every flight. This is the distance GLEC and ISO 14083
prescribe, so it is exact by definition.

## Sea

Ports on TEMT's own list (India's 37 ports and the main international ports) are joined by straight lines over open
water between offshore waypoints and ports, wherever the line stays at sea on Natural Earth's 1:50m land map, with
the shallow Palk Strait between India and Sri Lanka closed. The voyage is the shortest path over these lines
(through Suez where shorter), as a ship's track is. Other ports (1,568 worldwide, from UN/LOCODE) use the global
shipping-lane network (Eurostat searoute, from Oak Ridge National Laboratory), joined at the nearest lane points each
port reaches over water; lanes around India that crossed land were removed.

Built by `scripts/build-sea-data.py` and `scripts/build-sea-lanes.py`.

**Test** against NGA Pub. 151 *Distances Between Ports* (11th edition): 37 voyages from Mumbai, Chennai, Cochin,
Colombo and Durban.

| Voyages | Half within | Within 5% | Worst |
| --- | --- | --- | --- |
| All 37 | 2.6% | 32 | 11.2% (Mumbai–Port Louis) |
| Between ports on TEMT's list (22) | 1.4% | 22 | 4.6% (Chennai–Kolkata) |
| To or from other ports (15) | 4.5% | 10 | 11.2% (Mumbai–Port Louis) |

The 22 voyages between listed ports are part of the automatic tests.

## Inland waterway

Each National Waterway is a line of terminals and river points. Distances along it match what the Inland Waterways
Authority of India publishes: on NW-1, Haldia–Farakka 560 km, Farakka–Barh 400 km, Barh–Ghazipur 290 km,
Ghazipur–Prayagraj 370 km and Haldia–Varanasi 1,390 km, with the terminals between these points placed by their
distance along the river; NW-2, NW-3 and NW-16 match their official lengths of 891, 168 and 121 km. A distance
between two terminals on one waterway is the difference of their positions. Terminals on different waterways use
the straight line plus 30%, and the user is asked for the voyage record.

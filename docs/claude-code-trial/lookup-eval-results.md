# Reference lookup eval (Brief B section 9)

Generated: 2026-12-03T15:00:06.211Z · DEV · 19 of 19 items run.
Label data: `scripts/label-eval/expected.json` answer key first; key-skipped fields, model name, garment type and colours from the saved claude-opus-4-5 run (prompt `4ec58fa779`). Each item was saved for a temporary DEV user (pilot flag on) and looked up through the real `api/lookup-item.ts` handler.
Caps per item: 6 Firecrawl credits, 2 claude-haiku-5-5 calls, 22 s. Firecrawl $0.005 per credit (checked 2026-11-30; highest paid-plan rate).

## Summary

- Credits: 64 total, 3.37 per item · model calls: 13 · model cost $0.0123
- Cost: $0.3323 total, $0.0175 per item (Firecrawl $0.3200 + model $0.0123)
- As expected: 15/19 · misses: 4 · higher than expected (check): 0 · **WRONG: 0**
- Misses by cause: our logic 4 (3964, 3959, 3963, 3973+3974) · provider_error 0
- Haiku tokens: input 84025, output 7797 · page-facts calls 12, average output 631 tokens per call · extract_failed on none
- **Pictures delivered: 7/19** (3972, 3968, 3960, 3965, 3970, 3961, 3973+3974) · **credits per delivered picture: 9.14**
- Compared with the 2026-12-01 run: 51 credits, 8 pictures (3964, 3972, 3968, 3960, 3965, 3961, 3971, 3973), 6.38 credits per picture → now 64 credits, 7 pictures (gained: 3970, 3973+3974; lost: 3964, 3971)
- No picture, credits spent: 3964 (2: search 1 2); 3959 (2: search 1 2); 3963 (2: search 1 2); 3975 (2: search 1 2); 3966 (6: direct 1, search 1 2, search 2 2, search 2 read 1); 3962 (2: search 1 2); 3971 (6: search 1 2, search 2 2, search 2 read 2); 3958 (6: search 1 2, search 2 2, search 2 read 2)
- Cap hit on: 3968 (credits), 3960 (credits), 3965 (credits), 3970 (credits), 3966 (credits), 3973+3974 (credits) · timeouts (202): none

## Per item

| Item | Test | Expected | Level reached | Verdict | Picture delivered | Found by | Credits (by step) | Stage found | Review status | Model calls | Cost | Cap hit | Link check | Time | Facts | Source / reason |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 3964 | Aritzia 122897 | exact | none | miss (none) · our logic | no | – | 2 (search 1 2) | none | no_picture | 0 | $0.0100 | no | – | 3.6 s | brand ✗ "(empty)" (-); category ✓ Outerwear/Blazer (guess) | – no candidate passed the rules |
| 3972 | AGOLDE A9032-1206 | other_colour | other_colour | as expected | yes | search 1 | 4 (search 1 2, search 1 read 2) | compare | choose | 2 | $0.0221 | no | ok 200, ok 200 | 13.9 s | category ✓ Bottom/Jeans (guess) | [ebay.com](https://www.ebay.com/itm/235647845136) reference on page, colour not confirmed; type differs from the guessed type (Jeans vs Denim Shorts); same item as poshmark.com |
| 3959 | Columbia AM0781 | same_model / other_colour / exact | none | miss (none) · our logic | no | – | 2 (search 1 2) | none | no_picture | 0 | $0.0100 | no | – | 3.7 s | brand ✗ "(empty)" (-); category ✓ Outerwear/Puffer (guess) | – no candidate passed the rules |
| 3968 | Oysho 6280/226/200 | same_model | same_model | as expected | yes | direct | 6 (direct 1, search 1 2, search 2 2, search 2 read 1) | direct | choose | 2 | $0.0308 | credits | ok 200 | 12.1 s | category ✗ Activewear/Sports Bra (guess) | [oysho.com](https://www.oysho.com/es/leggings-tobillero-high-rise-comfortlux-l31216226?colorId=200&pelement=246201588&categoryId=0) brand route loaded a current product page; type differs from the guessed type (Sports Bra vs Leggings) |
| 3963 | Massimo Dutti 6688/555/716 | same_model | none | miss (none) · our logic | no | – | 2 (search 1 2) | none | no_picture | 0 | $0.0100 | no | – | 4.4 s | brand ✗ "(empty)" (-); category ✗ Top/Sweater (guess) | – no candidate passed the rules |
| 3975 | Massimo Dutti 5731/548/721 | none / same_model | none | as expected | no | – | 2 (search 1 2) | none | no_picture | 0 | $0.0100 | no | – | 4.2 s | – | – no candidate passed the rules |
| 3960 | Acquaverde CLYDE | same_model | same_model | as expected | yes | search 1 | 4 (search 1 2, search 1 read 2) | read | choose | 1 | $0.0208 | credits | ok 200 | 7.6 s | category ✗ Bottom/Jeans (guess) | [boutiquelevestiaire.com](https://boutiquelevestiaire.com/produit/chemise-acquaverde-clyde-denim-blue-light-used/) page names model CLYDE; type differs from the guessed type (Jeans vs Shirt) |
| 3965 | Reiss LARA | same_model (first: neutral) | same_model | as expected | yes | search 1 | 4 (search 1 2, search 1 read 2) | read | choose | 1 | $0.0216 | credits | ok 200, ok 200 | 15.9 s | category ✗ Top/Sweater (guess) | 1. [ebay.com](https://www.ebay.com/itm/167963983823) Reiss Lara Off The Shoulder Ribbed Neutral Beige Midi Dress (Neutral Beige)<br>2. [breuninger.com](https://www.breuninger.com/ie/b/reiss/lara-long-sleeved-shirt/1003109289/p/) REISS LARA long-sleeved shirt in beige (Beige) |
| 3970 | Pull&Bear 7684/359 | similar | similar | as expected | yes | search 2 | 6 (direct 1, search 1 2, search 2 2, search 2 read 1) | search2 | similar | 1 | $0.0308 | credits | ok 200 | 8.9 s | – | [poshmark.com](https://poshmark.com/listing/PullBear-Light-Blue-Wide-Leg-Cargo-Jeans-6aa386fa8974d05f711fee2b) same brand, same garment type and pattern |
| 3966 | Pull&Bear 4239/311 | none | none | as expected | no | – | 6 (direct 1, search 1 2, search 2 2, search 2 read 1) | none | no_picture | 1 | $0.0309 | credits | – | 11.0 s | – | – no candidate passed the rules |
| 3962 | Mango (barcode) | similar / none | none | as expected | no | – | 2 (search 1 2) | none | no_picture | 0 | $0.0100 | no | – | 4.2 s | – | – no candidate passed the rules |
| 3961 | Armani Exchange 6HYP18 | none / similar | similar | as expected | yes | search 2 | 6 (search 1 2, search 2 2, search 2 read 2) | search2 | similar | 1 | $0.0315 | no | ok 200 | 11.5 s | – | [editorialist.com](https://editorialist.com/p/armani-exchange-pressed-crease-tailored-trousers-45958812/) same brand, same garment type and pattern |
| 3971 | AEO | none / similar | none | as expected | no | – | 6 (search 1 2, search 2 2, search 2 read 2) | none | no_picture | 1 | $0.0312 | no | – | 9.3 s | – | – no candidate passed the rules |
| 3958 | Brandy Melville | similar / none | none | as expected | no | – | 6 (search 1 2, search 2 2, search 2 read 2) | none | no_picture | 1 | $0.0312 | no | – | 8.8 s | – | – no candidate passed the rules |
| 3967 | Alo (brand only) | similar / none | none | as expected | no | – | 0 (none) | skip | no_picture | 0 | $0.0000 | no | – | 3.6 s | – | – no code, barcode or model name to look up |
| 3969 | Saisei (brand only) | similar / none | none | as expected | no | – | 0 (none) | skip | no_picture | 0 | $0.0000 | no | – | 3.6 s | – | – no code, barcode or model name to look up |
| 3973+3974 | Vince V803679902 | other_colour | similar | miss (similar) · our logic | yes | search 2, rule 9 | 6 (search 1 2, rule 9 read 1, search 2 2, search 2 read 1) | search2 | choose | 2 | $0.0314 | credits | ok 200, ok 200 | 10.6 s | – | 1. [vince.com](https://www.vince.com/product/cashmere-weekend-v-neck-sweater-VR74978133CAMEL.html) Cashmere Weekend V-Neck Sweater (Camel)<br>2. [vince.com](https://www.vince.com/product/wool-and-cashmere-textured-turtleneck-sweater-V872079902.html) Wool and Cashmere Textured Turtleneck Sweater |
| 3982 | care side only | none | none | ok (skipped, 0 credits) | no | – | 0 (none) | skip | no_picture | 0 | $0.0000 | no | – | 4.1 s | – | – no code, barcode or model name to look up |
| 3988 | unreadable | none | none | ok (skipped, 0 credits) | no | – | 0 (none) | skip | no_picture | 0 | $0.0000 | no | – | 3.5 s | – | – no code, barcode or model name to look up |

## Similar / choose candidates

Every candidate returned as similar or as one of a choose pair, next to the item. Candidate type and department are what the page states (model read); pattern = pattern words in the product name and colour.

| Item | Item type | Item colour | Item pattern | Item department (label) | # | Candidate | Level | Type | Colour | Colour match | Pattern | Department (page) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 3965 | Sweater | Beige | Solid (plain) | not stated | 1 | [ebay.com](https://www.ebay.com/itm/167963983823) Reiss Lara Off The Shoulder Ribbed Neutral Beige Midi Dress | same_model | Midi Dress | Neutral Beige | same colour | plain | not stated |
| 3965 | Sweater | Beige | Solid (plain) | not stated | 2 | [breuninger.com](https://www.breuninger.com/ie/b/reiss/lara-long-sleeved-shirt/1003109289/p/) REISS LARA long-sleeved shirt in beige | same_model | Long Sleeve Shirt | Beige | same colour | plain | women |
| 3970 | Jeans | Blue | Solid (plain) | not stated | 1 | [poshmark.com](https://poshmark.com/listing/PullBear-Light-Blue-Wide-Leg-Cargo-Jeans-6aa386fa8974d05f711fee2b) Pull&Bear Light Blue Wide Leg Cargo Jeans | similar | Cargo Jeans | Light Blue | same colour | plain | women |
| 3961 | Tailored Trousers | Black | Solid (plain) | not stated | 1 | [editorialist.com](https://editorialist.com/p/armani-exchange-pressed-crease-tailored-trousers-45958812/) Pressed-crease Tailored Trousers | similar | Tailored Trousers | Black | same colour | plain | not stated |
| 3973+3974 | Sweater | Camel | Solid (plain) | not stated | 1 | [vince.com](https://www.vince.com/product/cashmere-weekend-v-neck-sweater-VR74978133CAMEL.html) Cashmere Weekend V-Neck Sweater | similar | V-Neck Sweater | Camel | same colour | plain | not stated |
| 3973+3974 | Sweater | Camel | Solid (plain) | not stated | 2 | [vince.com](https://www.vince.com/product/wool-and-cashmere-textured-turtleneck-sweater-V872079902.html) Wool and Cashmere Textured Turtleneck Sweater | similar | Turtleneck Sweater | – | unknown | plain | women |

## Dropped candidates (pages read but not returned)

| Item | Page | Says | Level | Why dropped |
|---|---|---|---|---|
| 3972 | [poshmark.com](https://poshmark.com/listing/AGOLDE-Parker-Denim-Vintage-Cutt-Off-Shorts-69c83f9ee9c77de4e1614661?enable_guest_buy_flow=true&ul_off=true) | AGOLDE Parker Denim Vintage Cutt Off Shorts · Jean Shorts · Blue · women | same_model | not in the top 3 / same product as another |
| 3968 | [mercadolibre.com.mx](https://www.mercadolibre.com.mx/gz/account-verification?go=https%3A%2F%2Fwww.mercadolibre.com.mx%2Foysho-leggings-tobillero-high-rise-comfortlux%2Fup%2FMLMU5291919250&tid=6ec66571-c00b-43f8-951b-83cd568ba148) | – · – · – · dept not stated | none | not a single product listing |
| 3960 | [boutiquelevestiaire.com](https://boutiquelevestiaire.com/categorie/par-marques/aquaverde/) | – · – · – · dept not stated | none | not a single product listing |
| 3966 | [ebay.com](https://www.ebay.com/itm/237115294440) | Pull&Bear Graphic T-Shirt Mens XL Navy Blue Short Sleeve Logo Tee · T-Shirt · Navy Blue · men | none | same brand, not similar: pattern differs (item plain, page graphic) |
| 3961 | [lyst.com](https://www.lyst.com/en-au/clothing/armani-exchange-logo-plaque-tailored-trousers-2/) | Pantalon De Costume À Plaque Logo · Tailored Trousers · Black · men | none | same brand, not similar: pattern differs (item plain, page graphic) |
| 3971 | [aeo.abfrl.in](https://aeo.abfrl.in/p/blue-button-up-shirts-617924.html) | American Eagle Men Blue Short Sleeve Button-Up Shirt · Button-Up Shirt · Blue · men | none | same brand, not similar: pattern differs (item checks, page plain) |
| 3971 | [ebay.com](https://www.ebay.com/itm/135269634576) | American Eagle Button Down Shirt Size XL AEO Long Sleeve Blue/White Stripe · Button Down Shirt · Blue/White Stripe · dept not stated | none | same brand, not similar: pattern differs (item checks, page stripes) |
| 3958 | [us.brandymelville.com](https://us.brandymelville.com/products/rue-plaid-top-1) | Rue Plaid Top · Button Up Shirt · Red and White Checkered · dept not stated | similar | no picture on the page |
| 3958 | [poshmark.com](https://poshmark.com/listing/Brandy-Melville-Red-and-White-Button-Down-Shirt-68596c4c5df8e779926ba518) | Brandy Melville Red and White Button Down Shirt · Button Down Shirt · Red and White · women | none | same brand, not similar: pattern differs (item checks, page plain) |

## Steps per item (match_attempts)

| Item | Step | Query / URL | Detail | Cost |
|---|---|---|---|---|
| 3964 | search1 | 122897 | 10 results; kept www.sigmaaldrich.com, www.elementalmicroanalysis.com, shop.advanceautoparts.com | $0.0100 |
| 3972 | search1 | "A9032-1206" PARKER | 10 results; kept poshmark.com, www.ebay.com, www.ebay.com | $0.0100 |
| 3972 | read | https://poshmark.com/listing/AGOLDE-Parker-Denim-Vintage-Cutt-Off-Shorts-69c83f9ee9c77de4e1614661?enable_guest_buy_flow= | status 200 | $0.0050 |
| 3972 | read | https://www.ebay.com/itm/235647845136 | status 200 | $0.0050 |
| 3972 | read | – | extract ok (2 page(s)) | $0.0019 |
| 3972 | compare | – | same=true  | $0.0002 |
| 3959 | search1 | AM0781 | 10 results; kept www.flightaware.com, us.trip.com, flyteam.jp | $0.0100 |
| 3968 | direct | https://www.oysho.com/es/x-l36280226?colorId=200 | status 200 → https://www.oysho.com/es/leggings-tobillero-high-rise-comfortlux-l31216226?colorId=200&pelement=246201588&categoryId=0 | $0.0050 |
| 3968 | search1 | Oysho 6280/226 | 10 results; kept www.oysho.com, www.oysho.com, www.oysho.com | $0.0100 |
| 3968 | read | – | extract ok (1 page(s)) | $0.0005 |
| 3968 | search2 | "Oysho" Leggings tobillero high rise Comfortlux Grey | 10 results; kept www.oysho.com, www.oysho.com, www.oysho.com | $0.0100 |
| 3968 | read | https://www.mercadolibre.com.mx/oysho-leggings-tobillero-high-rise-comfortlux/up/MLMU5291919250 | status 200 | $0.0050 |
| 3968 | read | – | extract ok (1 page(s)) | $0.0003 |
| 3963 | search1 | 6688/555 | 10 results; kept www.realty.com, www.dotsearch.io, www.whitepages.com | $0.0100 |
| 3975 | search1 | 5731/548 | 10 results; kept www.zillow.com, www.redfin.com, www.zillow.com | $0.0100 |
| 3960 | search1 | "Acquaverde" CLYDE Blue | 10 results; kept boutiquelevestiaire.com, boutiquelevestiaire.com, www.revolve.com | $0.0100 |
| 3960 | read | https://boutiquelevestiaire.com/produit/chemise-acquaverde-clyde-denim-blue-light-used/ | status 200 | $0.0050 |
| 3960 | read | https://boutiquelevestiaire.com/categorie/par-marques/aquaverde/ | status 200 | $0.0050 |
| 3960 | read | – | extract ok (2 page(s)) | $0.0008 |
| 3965 | search1 | "Reiss" LARA Beige | 10 results; kept www.ebay.com, www.breuninger.com, www.zalando.at | $0.0100 |
| 3965 | read | https://www.ebay.com/itm/167963983823 | status 200 | $0.0050 |
| 3965 | read | https://www.breuninger.com/ie/b/reiss/lara-long-sleeved-shirt/1003109289/p/ | status 200 | $0.0050 |
| 3965 | read | – | extract ok (2 page(s)) | $0.0016 |
| 3970 | direct | https://www.pullandbear.com/es/x-l07684359?colorId=427 | status 410 | $0.0050 |
| 3970 | search1 | Pull&Bear 7684/359 | 10 results; kept www.pullandbear.com, www.pullandbear.com, www.pullandbear.com | $0.0100 |
| 3970 | search2 | "Pull&Bear" Jeans Blue | 10 results; kept poshmark.com, www.ebay.com, en.zalando.de | $0.0100 |
| 3970 | read | https://poshmark.com/listing/PullBear-Light-Blue-Wide-Leg-Cargo-Jeans-6aa386fa8974d05f711fee2b | status 200 | $0.0050 |
| 3970 | read | – | extract ok (1 page(s)) | $0.0008 |
| 3966 | direct | https://www.pullandbear.com/es/x-l04239311?colorId=434 | status 410 | $0.0050 |
| 3966 | search1 | Pull&Bear 4239/311 | 10 results; kept www.pullandbear.com, www.pullandbear.com, www.pullandbear.com | $0.0100 |
| 3966 | search2 | "Pull&Bear" T-Shirt Navy | 10 results; kept www.ebay.com, in.pinterest.com, www.asos.com | $0.0100 |
| 3966 | read | https://www.ebay.com/itm/237115294440 | status 200 | $0.0050 |
| 3966 | read | – | extract ok (1 page(s)) | $0.0009 |
| 3962 | search1 | 8445791512981 | 10 results; kept www.ebay.com, www.walmart.com, www.midwesthose.com | $0.0100 |
| 3961 | search1 | Armani Exchange 6HYP18 YNPNZ | 10 results; kept www.ebay.com, www.armani.com, www.armani.com | $0.0100 |
| 3961 | search2 | "Armani Exchange" Tailored Trousers Black | 10 results; kept www.lyst.com, editorialist.com, editorialist.com | $0.0100 |
| 3961 | read | https://www.lyst.com/en-au/clothing/armani-exchange-logo-plaque-tailored-trousers-2/ | status 200 | $0.0050 |
| 3961 | read | https://editorialist.com/p/armani-exchange-pressed-crease-tailored-trousers-45958812/ | status 200 | $0.0050 |
| 3961 | read | – | extract ok (2 page(s)) | $0.0015 |
| 3971 | search1 | AEO 6081072879 | 10 results; kept www.aeo-inc.com, storelocations.ae.com, finance.yahoo.com | $0.0100 |
| 3971 | search2 | "AEO" Button-Down Blue | 10 results; kept aeo.abfrl.in, www.ebay.com, poshmark.com | $0.0100 |
| 3971 | read | https://aeo.abfrl.in/p/blue-button-up-shirts-617924.html | status 200 | $0.0050 |
| 3971 | read | https://www.ebay.com/itm/135269634576 | status 200 | $0.0050 |
| 3971 | read | – | extract ok (2 page(s)) | $0.0012 |
| 3958 | search1 | Brandy Melville ML041-Z293S | 10 results; kept us.brandymelville.com, us.brandymelville.com, brandymelville.com | $0.0100 |
| 3958 | search2 | "Brandy Melville" Button-Down Red | 10 results; kept us.brandymelville.com, poshmark.com, www.ebay.com | $0.0100 |
| 3958 | read | https://us.brandymelville.com/products/rue-plaid-top-1 | status 200 | $0.0050 |
| 3958 | read | https://poshmark.com/listing/Brandy-Melville-Red-and-White-Button-Down-Shirt-68596c4c5df8e779926ba518 | status 200 | $0.0050 |
| 3958 | read | – | extract ok (2 page(s)) | $0.0012 |
| 3973+3974 | search1 | Vince V803679902 | 10 results; kept www.vince.com, www.vince.com, www.vince.com | $0.0100 |
| 3973+3974 | read | https://www.vince.com/product/wool-and-cashmere-textured-turtleneck-sweater-V872079902.html | status 200 | $0.0050 |
| 3973+3974 | read | – | extract ok (1 page(s)) | $0.0007 |
| 3973+3974 | search2 | "Vince" Sweater Camel | 10 results; kept www.vince.com, www.vince.com, www.ebay.com | $0.0100 |
| 3973+3974 | read | https://www.vince.com/product/cashmere-weekend-v-neck-sweater-VR74978133CAMEL.html | status 200 | $0.0050 |
| 3973+3974 | read | – | extract ok (1 page(s)) | $0.0008 |

## Label data used

| Item | brand | style_code | color_code | barcode | size | model_name | garment colour (from) | pattern | category (source) |
|---|---|---|---|---|---|---|---|---|---|
| 3964 | – | 122897 | – | – | – | – | Grey (label photo) | Solid | Outerwear/Blazer (guess) |
| 3972 | – | A9032-1206 | – | – | – | PARKER | Blue (label photo) | Solid | Bottom/Jeans (guess) |
| 3959 | – | AM0781 | – | – | – | – | Grey (label photo) | Solid | Outerwear/Puffer (guess) |
| 3968 | Oysho | 6280/226 | 200 | 36280226200018 | XS | – | Grey (label photo) | Solid | Activewear/Sports Bra (guess) |
| 3963 | – | 6688/555 | 716 | 06688555716023 | S | – | Brown (label photo) | Solid | Top/Sweater (guess) |
| 3975 | – | 5731/548 | 721 | 05731548721014 | XS | – | Brown (label photo) | Solid | Outerwear/Puffer (guess) |
| 3960 | Acquaverde | – | – | – | XS | CLYDE | Blue (label photo) | Solid | Bottom/Jeans (guess) |
| 3965 | Reiss | SG 29.2.248.03 | – | – | – | LARA | Beige (label photo) | Solid | Top/Sweater (guess) |
| 3970 | Pull&Bear | 7684/359 | 427 | 07684359427386 | 38 | – | Blue (label photo) | Solid | Bottom/Jeans (guess) |
| 3966 | Pull&Bear | 4239/311 | 434 | 04239311434037 | M | – | Navy (label photo) | Solid | Top/T-Shirt (guess) |
| 3962 | – | 3 7 312 | 99 | 8445791512981 | 34 | – | Navy (label photo) | Solid | Bottom/Tailored Trousers (guess) |
| 3961 | Armani Exchange | 6HYP18 YNPNZ | – | – | 2 | – | Black (label photo) | Solid | Bottom/Tailored Trousers (guess) |
| 3971 | AEO | 6081072879 | – | – | – | – | Blue (label photo) | Plaid | Top/Button-Down (guess) |
| 3958 | Brandy Melville | ML041-Z293S | – | – | – | – | Red (label photo) | Plaid | Top/Button-Down (guess) |
| 3967 | Alo | – | – | – | XS | – | Black (label photo) | Solid | Activewear/Leggings (guess) |
| 3969 | Saisei | – | – | – | S | – | Navy (label photo) | Solid | Top/Sweater (guess) |
| 3973+3974 | Vince | V803679902 | – | – | S | – | Camel (label photo) | Solid | Top/Sweater (guess) |
| 3982 | – | – | – | – | – | – | Grey (label photo) | Solid | Top/T-Shirt (guess) |
| 3988 | – | – | – | – | – | – | Navy (label photo) | – | Top/- (guess) |

# Colour Scanner – shop import (Chrome / Edge / Brave)

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick this `extension/` folder.
2. Open a shop category page (for example H&M shirts) in your normal browser, logged in as usual.
3. Click the extension icon → **Scan this page → file**. It scrolls to load more items, reads each product's
   picture, title, price and link, shrinks the pictures, and saves `colour-scanner-<shop>-<time>.json` to Downloads.
4. In the app: **Saved → Shop → Import shop file**. The app measures each garment's colour and sorts by season fit.

How it reads a page: Shopify shops via their `/collections/…/products.json`; otherwise JSON-LD product data;
otherwise a generic "link + picture + price" card detector. Runs only when you click; reads only the open tab.
Use at human pace on pages you opened yourself; many shops' terms restrict automated access.

# Connecting CGTrader

[CGTrader](https://www.cgtrader.com) is a 3D model marketplace. The app can copy models **to** CGTrader. It can't copy them **from** CGTrader.

## What to expect

- **Destination only.** CGTrader's API can't list the models on your account. It only searches the whole marketplace, with no filter for author. So the app has no way to find your own models to copy out.
- **Drafts only.** Each model is added as a new **draft** on your account. The app never publishes anything. Before a model goes on sale, CGTrader expects you to check its images, details and price, so you publish each draft on CGTrader yourself when it's ready.
- **The API documentation is old.** Most of CGTrader's [API pages](https://api.cgtrader.com/docs/index.html) date from 2013 to 2016, and some of them contradict each other. For example, one page names the first license `royalty_free` and another names it `general`. The app follows the pages as closely as it can, but it hasn't been tested against a live account. Start carefully:
  1. Do a dry run first (`--dry-run` on the command line, or **Try a practice run** in the app). It shows what each model will become on CGTrader and sends nothing.
  2. Then copy **one** model. Open it in your CGTrader uploads and check its title, description, tags, category, file and image.
  3. Copy the rest only after that one looks right.

## What you need

- An **access token** from a CGTrader OAuth application
- The **category** and **subcategory** the models go in, as CGTrader slugs, such as `furniture` and `chair`

### Getting an access token

CGTrader's API signs you in through OAuth.

1. Sign in to CGTrader and open [OAuth applications → New](https://www.cgtrader.com/oauth/applications/new). Create an application. Any name will do. For the redirect URI, use `urn:ietf:wg:oauth:2.0:oob` if CGTrader accepts it, or any address you control.
2. Authorize the application with your account. CGTrader gives you an authorization code, and you exchange it for an **access token** at `https://api.cgtrader.com/oauth/token` (`grant_type=authorization_code`, with your client id and secret). CGTrader's [overview page](https://api.cgtrader.com/docs/overview.html) shows the steps.
3. Paste the access token into the app. On the command line, set `CGTRADER_ACCESS_TOKEN`.

The app sends the token as `Authorization: Bearer …`, and only to api.cgtrader.com. If your CGTrader account settings offer an **API key** instead, try pasting that. CGTrader's authentication page mentions API keys but doesn't say how they're sent.

The token acts as your account and can do anything the API allows, including publishing and deleting. The app only creates drafts and adds files and images to them.

## Category, license and price

CGTrader needs every model to have one category and one subcategory. All the models in one copy go in the ones you choose. When the app connects, it checks your choice against CGTrader's list of categories. If the choice is wrong, the message lists the valid options.

On the command line:

```sh
modelmover migrate --from lepoly --to cgtrader \
  --cgtrader-category furniture --cgtrader-subcategory chair \
  --dry-run
```

- `--cgtrader-license`: `royalty_free` (the default), `editorial` or `custom`. With `custom`, the model's own license, such as CC Attribution, becomes the license text. A model with no license can't go up as `custom`. The model's original license is always named in its description.
- `--cgtrader-price`: the download price in dollars. The default is `0`, which makes the model free. You can change the price on CGTrader before you publish.

## What each field becomes

| Field | On CGTrader |
| --- | --- |
| Name | Title |
| Description | Description, with a line at the end naming where the model came from, its author, its categories, its license, and NoAI if set |
| Tags | Tags. CGTrader needs at least 5. When a model has fewer, the app adds its categories, then words from its name, then the CGTrader subcategory and category, then generic words such as "3d" and "model". The dry run lists the tags it added. |
| Categories | Named in the description. The model goes in the category you chose. |
| License | The CGTrader license you chose. The original license is named in the description. |
| Thumbnail | Uploaded as the draft's first image, when the source has one. Add more images on CGTrader. |
| File | One file per model. A model made of several files, such as a glTF with separate textures, is sent as one zip. |
| Collections, creation date | Not copied |

## Using it

In the app, pick **CGTrader** on **To** (it can't be picked on **From**), and fill in **Access token**, **Category slug**, **Subcategory slug**, **License (royalty_free, editorial or custom)** and **Price in USD (empty or 0 = free)**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export CGTRADER_ACCESS_TOKEN=…
modelmover migrate --from sketchfab --to cgtrader --cgtrader-category furniture --cgtrader-subcategory chair --dry-run
modelmover migrate --from sketchfab --to cgtrader --cgtrader-category furniture --cgtrader-subcategory chair --models abc123
```

The second command copies one model, by id or exact name, so you can check it on CGTrader before the rest.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If something goes wrong

| The app says | What to do |
| --- | --- |
| "CGTrader did not accept this access token" | Get a new token from your OAuth application. Tokens can expire. |
| "CGTrader has no category …" or "… has no subcategory …" | Choose one from the list in the message. |
| "CGTrader says this account is suspended" | Contact CGTrader. |
| "CGTrader made draft … but did not take its file" | CGTrader created the draft without a file. Delete that draft on CGTrader, then copy the model again. |

A copy that fails while sending is **not retried**. CGTrader's API has no way to recognize a repeated request, so a retry could create a second draft. If a copy was interrupted, check your CGTrader drafts before you run it again.

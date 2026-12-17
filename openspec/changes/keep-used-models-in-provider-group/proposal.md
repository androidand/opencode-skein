# Keep used models in their provider's group

## Why

The model picker removes a model from its provider's group once it is in Favorites or Recent. A provider whose
good models have been used is left showing only the ones nobody picks. One local host served four models, and
its group showed just the leftover decision models, so the host looked broken although everything was served.

The rows under Favorites and Recent also print the word "undefined" after the provider name when the host has no
fit verdict for the model, for example "host-aundefined".

## What Changes

- A provider's group lists every model of that provider that is not deprecated. Favorites and Recent become
  shortcuts to those models instead of the place they are moved to.
- A Favorites or Recent row shows the provider name, plus the fit verdict when there is one.

## Non-Goals

- No change to search, which already lists every model once.
- No change to model discovery. The list is still built when opencode starts.

## Impact

- `packages/tui/src/component/dialog-model.tsx`

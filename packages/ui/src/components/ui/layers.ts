// Global stacking order. Literal classes are the canonical values so Tailwind's
// static scanner can emit every layer, and imperative consumers use the same values.
export const UI_LAYER = {
  navigation: 'z-[200]',
  popover: 'z-[300]',
  modal: 'z-[400]',
  modalPopover: 'z-[450]',
  tooltip: 'z-[500]',
  toast: 'z-[600]',
} as const;

// Tippy and other imperative overlays require numbers, not Tailwind classes.
function layerIndex(layer: `z-[${number}]`): number {
  return Number(layer.slice(3, -1));
}

export const UI_LAYER_INDEX = {
  navigation: layerIndex(UI_LAYER.navigation),
  popover: layerIndex(UI_LAYER.popover),
  modal: layerIndex(UI_LAYER.modal),
  modalPopover: layerIndex(UI_LAYER.modalPopover),
  tooltip: layerIndex(UI_LAYER.tooltip),
  toast: layerIndex(UI_LAYER.toast),
} as const;

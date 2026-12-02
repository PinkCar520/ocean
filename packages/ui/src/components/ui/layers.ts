// Global stacking order. Portal overlays must sit above application navigation.
export const UI_LAYER_INDEX = { navigation: 200, popover: 300, modal: 400, modalPopover: 450, tooltip: 500, toast: 600 } as const;

// Literal classes keep Tailwind's static scanner aware of every layer.
export const UI_LAYER = {
  navigation: 'z-[200]',
  popover: 'z-[300]',
  modal: 'z-[400]',
  modalPopover: 'z-[450]',
  tooltip: 'z-[500]',
  toast: 'z-[600]',
} as const;

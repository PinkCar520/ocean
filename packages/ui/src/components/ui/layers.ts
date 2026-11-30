// Global stacking order. Portal overlays must sit above application navigation.
export const UI_LAYER = {
  navigation: 'z-[200]',
  popover: 'z-[300]',
  modal: 'z-[400]',
  tooltip: 'z-[500]',
  toast: 'z-[600]',
} as const;

'use client'

import { createContext, useContext } from 'react'
import { UI_LAYER } from './layers'

export const ModalOverlayContext = createContext(false)

export function usePopoverLayer() {
  return useContext(ModalOverlayContext) ? UI_LAYER.modalPopover : UI_LAYER.popover
}

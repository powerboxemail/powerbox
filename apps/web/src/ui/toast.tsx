import {
  Toast,
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  createToaster,
} from '@ui-sdk/react/toast'
import { X } from 'lucide-react'

export const toast = createToaster()

export function Toasts() {
  return (
    <ToastRegion toaster={toast} side="bottom" align="center">
      {() => (
        <Toast>
          <div className="toastText">
            <ToastTitle />
            <ToastDescription />
          </div>
          <ToastAction />
          <ToastClose aria-label="Dismiss">
            <X size={16} />
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  )
}

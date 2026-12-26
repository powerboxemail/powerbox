import React from 'react'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog'

export function Demo() {
  return (
    <Dialog>
      <DialogTrigger className="demo-trigger" aria-label="Watch demo">
        <span className="demo-badge">
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M3 2.8a1.3 1.3 0 0 1 2-1.1l8.4 5.2a1.3 1.3 0 0 1 0 2.2L5 14.3a1.3 1.3 0 0 1-2-1.1Z" />
          </svg>
          Watch demo <span>1:12</span>
        </span>
      </DialogTrigger>
      <DialogContent className="demo-player">
        <header>
          <DialogTitle>powerbox in action</DialogTitle>
          <DialogClose aria-label="Close demo">
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              <path
                d="m5 5 10 10M15 5 5 15"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </DialogClose>
        </header>
        <video
          aria-label="powerbox in use: two domains in one inbox, a reply, a draft-only key for an AI agent, Claude writing six drafts, one edited and sent by hand, and the audit log"
          controls
          playsInline
          autoPlay
          src="/powerbox-demo.mp4"
        />
      </DialogContent>
    </Dialog>
  )
}

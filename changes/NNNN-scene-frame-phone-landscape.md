---
section: Fixed
---
- **Test Room: on a phone held sideways, the whole scene fits on screen (#NNNN).** Under the page's header, a running scene's stage was taller than the space left, so its lower part was off screen, and scrolling to it moved its top under the header. With a touch screen and little height (the stylesheet's `(pointer: coarse) and (max-height: 540px)`), the stage is now at most as tall as the area under the header and is brought to the top of it once when the scene starts, so the whole scene is in view with no scrolling. A desktop and a phone held upright are unchanged; it needs no scene switch.

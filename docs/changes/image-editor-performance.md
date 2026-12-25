### Changed

- The Image Editor keeps up with the pointer on large photos and busy designs. The canvas draws only the pixels your screen shows, moving a layer reuses its picture instead of drawing it again, and large photos open from smaller copies prepared in the background. The color picker, selections, erasing and exports still read the design at full size.
- Opening a design or switching pages shows its last preview until the page itself is ready.
- Page thumbnails and exports reuse their renderers, and image encoding and background-removal preparation run off the main thread.

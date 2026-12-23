### Changed

- Video Editor exports that have to be drawn again are much faster on computers without a hardware video encoder. Zooms, crops, layouts with several clips, blurred backgrounds, color looks, photos, fades and nested sequences no longer pass through the graphics card, and work is divided at your cuts. Recordings and screen captures made smaller in these exports also come out a little sharper.
- 4K recordings no longer start more export workers than a computer with little memory can hold.
- H.264 recordings with B-frames, which most phones and cameras make, keep their original picture in the stretches of an export where nothing is on top.

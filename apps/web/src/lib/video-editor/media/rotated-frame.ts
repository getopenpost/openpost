/** Draws a coded picture upright: decoders return it before the container's rotation. */
export function drawRotatedFrame(
	context: OffscreenCanvasRenderingContext2D,
	source: CanvasImageSource,
	width: number,
	height: number,
	rotation: number
): void {
	const turns = ((Math.round(rotation / 90) % 4) + 4) % 4;
	if (turns === 0) {
		context.drawImage(source, 0, 0, width, height);
		return;
	}
	context.save();
	if (turns === 1) {
		context.translate(width, 0);
		context.rotate(Math.PI / 2);
		context.drawImage(source, 0, 0, height, width);
	} else if (turns === 2) {
		context.translate(width, height);
		context.rotate(Math.PI);
		context.drawImage(source, 0, 0, width, height);
	} else {
		context.translate(0, height);
		context.rotate(-Math.PI / 2);
		context.drawImage(source, 0, 0, height, width);
	}
	context.restore();
}

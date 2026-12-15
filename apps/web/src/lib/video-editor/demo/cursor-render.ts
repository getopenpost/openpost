import type { CursorPose } from './cursor-timeline.ts';
const paths = {
	arrow: 'M0 0 L2 21 L7 16 L11 25 L15 23 L11 14 L19 14 Z',
	hand: 'M0 0 Q2 0 2 2 V9 Q5 6 7 10 Q10 8 12 11 Q16 10 16 15 L14 24 H1 L-6 14 Q-7 10 -3 12 L-2 13 V2 Q-2 0 0 0 Z',
	text: 'M-5 -12 H5 M0 -12 V12 M-5 12 H5'
};
export function drawCursor(
	ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
	p: CursorPose
) {
	ctx.save();
	ctx.strokeStyle = p.cursor.color;
	ctx.fillStyle = p.cursor.color;
	if (p.ring) {
		ctx.save();
		ctx.globalAlpha *= 1 - p.ring.progress;
		ctx.lineWidth = p.size * 0.09;
		ctx.beginPath();
		ctx.arc(p.ring.x, p.ring.y, p.size * (0.35 + p.ring.progress), 0, 2 * Math.PI);
		ctx.stroke();
		ctx.restore();
	}
	ctx.translate(p.x, p.y);
	ctx.scale(p.size / 25, p.size / 25);
	if (p.cursor.halo) {
		ctx.save();
		ctx.globalAlpha *= 0.28;
		ctx.beginPath();
		ctx.arc(0, 0, 19, 0, 2 * Math.PI);
		ctx.fill();
		ctx.restore();
	}
	if (p.cursor.mode === 'pointer') {
		const path = new Path2D(paths[p.glyph]);
		ctx.lineJoin = 'round';
		ctx.strokeStyle = '#171717';
		ctx.lineWidth = p.glyph === 'text' ? 4 : 2.5;
		ctx.stroke(path);
		if (p.glyph === 'text') {
			ctx.strokeStyle = p.cursor.color;
			ctx.lineWidth = 2;
			ctx.stroke(path);
		} else ctx.fill(path);
	}
	ctx.restore();
}

import { m } from '#lib/paraglide/messages.js';
import type { ShapeType } from '../project/types';
import type { AddShapeItemStyle } from '../timeline/actions/items';

export interface ShapePreset {
	id: string;
	type: ShapeType;
	label: () => string;
	/** 24x24 icon path for primitives. */
	path?: string;
	style?: AddShapeItemStyle;
}

/** The Elements gallery's shapes: two full-canvas fills, then primitives and the pen. */
export const SHAPE_PRESETS: readonly ShapePreset[] = [
	{
		id: 'arrow',
		type: 'arrow',
		label: m.video_editor_transition_shape_arrow,
		path: 'M2 10H13V5L22 12L13 19V14H2Z'
	},
	{ id: 'highlight', type: 'highlight', label: m.demo_highlight, path: 'M3 5H21V19H3Z' },
	{
		id: 'spotlight',
		type: 'spotlight',
		label: m.demo_spotlight,
		style: { sizeMode: 'canvas' },
		path: 'M2 3H22V21H2Z M7 8V16H17V8Z'
	},
	{
		id: 'solid',
		type: 'rectangle',
		label: m.video_editor_shape_fill_solid,
		style: { fillType: 'solid', fillColor: '#f97316', sizeMode: 'canvas' }
	},
	{
		id: 'gradient',
		type: 'rectangle',
		label: m.video_editor_shape_fill_linear,
		style: {
			fillType: 'linear',
			fillColor: '#f97316',
			gradientStartColor: '#f97316',
			gradientEndColor: '#6366f1',
			gradientAngle: 135,
			sizeMode: 'canvas'
		}
	},
	{
		id: 'rectangle',
		type: 'rectangle',
		label: m.common_rectangle,
		path: 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z'
	},
	{
		id: 'circle',
		type: 'circle',
		label: m.common_circle,
		path: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z'
	},
	{
		id: 'ellipse',
		type: 'ellipse',
		label: m.common_ellipse,
		path: 'M2.5 12c0-4.1 4.3-7 9.5-7s9.5 2.9 9.5 7-4.3 7-9.5 7-9.5-2.9-9.5-7Z'
	},
	{
		id: 'triangle',
		type: 'triangle',
		label: m.video_editor_shape_primitive_triangle,
		path: 'M12 3 22 20H2Z'
	},
	{
		id: 'star',
		type: 'star',
		label: m.video_editor_shape_primitive_star,
		path: 'm12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5-5.9-3.1-5.9 3.1 1.2-6.5-4.8-4.6 6.6-.9Z'
	},
	{
		id: 'polygon',
		type: 'polygon',
		label: m.video_editor_shape_primitive_polygon,
		path: 'm7 3.3 10 0 5 8.7-5 8.7H7L2 12Z'
	},
	{
		id: 'heart',
		type: 'heart',
		label: m.video_editor_shape_primitive_heart,
		path: 'M12 21S3 16 3 9.5C3 4.7 9.1 3 12 7c2.9-4 9-2.3 9 2.5C21 16 12 21 12 21Z'
	},
	{
		id: 'path',
		type: 'path',
		label: m.video_editor_path_pen_mode,
		path: 'M4 19c3.5-8 6-12 9-12 2.7 0 2.7 4 5.5 4 1.1 0 1.8-.7 2.5-2M4 19l4-1-3-3-1 4Z'
	}
];

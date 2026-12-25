import type { Component, ComponentProps } from 'svelte';
import { toast, type ExternalToast } from 'svelte-sonner';

export type ToastTone = 'neutral' | 'success' | 'error' | 'info' | 'warning';

let scopedToasterId: string | undefined;

/**
 * Sends every toast to the `<Toaster id={id}>` a full-screen surface mounts
 * (the Video Editor places its own above the inspector, clear of the
 * timeline) until the returned cleanup runs.
 */
export function routeToastsTo(id: string): () => void {
	scopedToasterId = id;
	return () => {
		if (scopedToasterId === id) scopedToasterId = undefined;
	};
}

export function showToast(
	message: string,
	tone: ToastTone = 'neutral',
	options?: {
		actionLabel?: string;
		onAction?: () => void;
		position?: ExternalToast['position'];
		duration?: number;
		id?: string | number;
		description?: string;
		closeButton?: boolean;
		/** Runs once the message leaves without its action, however it leaves. */
		onClose?: () => void;
	}
) {
	const data: ExternalToast = {};
	if (scopedToasterId !== undefined) data.toasterId = scopedToasterId;
	if (options?.position) data.position = options.position;
	if (options?.duration !== undefined) data.duration = options.duration;
	if (options?.id !== undefined) data.id = options.id;
	if (options?.description !== undefined) data.description = options.description;
	if (options?.closeButton !== undefined) data.closeButton = options.closeButton;
	if (options?.actionLabel && options.onAction) {
		data.action = { label: options.actionLabel, onClick: options.onAction };
	}
	if (options?.onClose) {
		data.onDismiss = options.onClose;
		data.onAutoClose = options.onClose;
	}
	return tone === 'success'
		? toast.success(message, data)
		: tone === 'error'
			? toast.error(message, data)
			: tone === 'info'
				? toast.info(message, data)
				: tone === 'warning'
					? toast.warning(message, data)
					: toast(message, data);
}

/**
 * A toast that renders its own content, for results with more than one action.
 * The component receives `toastId` so its buttons can dismiss it.
 */
export function showCustomToast<Props extends { toastId: string }>(
	component: Component<Props>,
	props: Props,
	options?: { duration?: number }
) {
	const componentProps: ComponentProps<Component<Props>> = props;
	const data: ExternalToast<Component<Props>> = {
		id: props.toastId,
		componentProps
	};
	if (scopedToasterId !== undefined) data.toasterId = scopedToasterId;
	if (options?.duration !== undefined) data.duration = options.duration;
	return toast.custom(component, data);
}

export function dismissToast(id?: string | number): void {
	toast.dismiss(id);
}

import './editor-dialog.css';
import { holdUpdate } from './update-lock.ts';

/** Safari pans and shrinks the visual viewport as its keyboard appears.
 * Keep the editor's submit button within reach and defer reloads until close. */
export function showEditorDialog(dialog: HTMLDialogElement) {
	dialog.showModal();
	const release = holdUpdate();
	const viewport = window.visualViewport;
	const fit = () => {
		if (!viewport) return;
		dialog.style.setProperty('--editor-top', viewport.offsetTop + 'px');
		dialog.style.setProperty('--editor-height', viewport.height + 'px');
	};
	fit();
	viewport?.addEventListener('resize', fit);
	viewport?.addEventListener('scroll', fit);
	return () => {
		viewport?.removeEventListener('resize', fit);
		viewport?.removeEventListener('scroll', fit);
		release();
	};
}

import type { Editor } from '@tiptap/core';
import Bold from '@lucide/svelte/icons/bold';
import Italic from '@lucide/svelte/icons/italic';
import Strikethrough from '@lucide/svelte/icons/strikethrough';
import Underline from '@lucide/svelte/icons/underline';
import Code from '@lucide/svelte/icons/code';

export const inline = [
	{ icon: Bold, label: 'Bold', type: 'bold', run: (e: Editor) => e.commands.toggleBold() },
	{ icon: Italic, label: 'Italic', type: 'italic', run: (e: Editor) => e.commands.toggleItalic() },
	{ icon: Underline, label: 'Underline', type: 'underline', run: (e: Editor) => e.commands.toggleUnderline() },
	{ icon: Strikethrough, label: 'Strikethrough', type: 'strike', run: (e: Editor) => e.commands.toggleStrike() },
	{ icon: Code, label: 'Inline code', type: 'code', run: (e: Editor) => e.commands.toggleCode() }
];

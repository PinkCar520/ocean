import isInCi from 'is-in-ci';

export {beginSynchronizedOutput as bsu, endSynchronizedOutput as esu} from './termio/dec.js';

export function shouldSynchronize(
	stream: NodeJS.WritableStream,
	isInteractive?: boolean,
): boolean {
	return (
		'isTTY' in stream &&
		(stream as NodeJS.WritableStream & {isTTY: boolean}).isTTY &&
		(isInteractive ?? !isInCi)
	);
}

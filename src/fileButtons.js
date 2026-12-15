// Callback payloads contain only an identifier; authorization is always rechecked on click.
export function fileButtons(files){
 return {inline_keyboard:files.slice(0,20).map(file=>[{text:`Open ${file.filename.slice(0,42)} · ${file.id.slice(-6)}`,callback_data:`file:${file.id}`}])};
}

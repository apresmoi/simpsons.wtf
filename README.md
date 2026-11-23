# Compositor de escenas de Los Simpson

Editor local: video, bloques de diálogo por personaje, pausas, acciones y tomas alternativas. Fuentes objetivo: recopilaciones de unos 30 minutos o más, con doblaje español latino como se emitía en Argentina.

Ejecutar desde un terminal nuevo:

```sh
cd /Users/apresmoi/Documents/belbi/simpsons
python3 -m http.server 8873 --bind 127.0.0.1
```

Abrir http://127.0.0.1:8873. Si el servidor de la sesión sigue activo, basta con abrir esa dirección.

Para probar video real, abrir http://127.0.0.1:8873/?story=pilot o pulsar "Probar video real" y luego reproducir. La muestra inicial contiene tres fragmentos de Bart y Homero (4,8 segundos). En Historias, "El tesoro de Homero · inventada" combina palabras de escenas distintas. El editor carga automáticamente dataset/catalog.json sin reemplazar el guion guardado. Su resumen actualizado aparece en Fuentes. Los personajes inferidos por diálogo están señalados en la interfaz; los tiempos automáticos de Whisper requieren ajuste auditivo.

La demo separada es sintética, sin audio ni imágenes de la serie. Fuentes permite importar JiangLens, registrar fragmentos y etiquetar clips visuales. Historias permite abrir ejemplos y archivos .simpsons.json; Compartir guarda la composición editable localmente, sin publicar ni generar MP4.

En teléfono se empieza por el guion; Ver video abre la vista de reproducción y Historia permite editar en un panel. En tablet el video queda arriba.

Las recopilaciones sugeridas duran 48:11 y 31:10. Se comprobó la reproducción incrustada, no se ha validado su doblaje escuchando el audio. Las seis fuentes aportadas por el usuario están registradas en dataset/sources.json. Las seis fuentes completas tienen 12.017 palabras transcritas, de las cuales 12.014 se pueden indexar. El catálogo ofrece 1.114 fragmentos con 8.982 palabras atribuidas: 100 mediante revisión visual previa y 8.882 inferidas por el diálogo. Las 3.032 palabras sin atribución permanecen fuera de la composición por personaje. Las identidades de los grupos de voz no equivalen automáticamente a personajes.

YouTube introduce esperas y cortes aproximados. Este piloto no demuestra precisión por palabra ni exporta un video final; comparte historias editables en JSON. La reproducción del guion inventado de 13 recortes llegó al final en Chromium headless, pero tres recortes muy breves se saltaron por exceso de búsqueda; hubo esperas de 0,3 a 0,9 segundos. No se considera reproducción precisa todavía.

JiangLens aporta los notebooks de descarga, pyannote y faster-whisper. Su asignación de hablantes por segmento requiere revisión en intercambios rápidos. Se procesó un piloto de dos minutos en Colab L4 y luego se autorizó procesar las seis fuentes completas. Los trabajos y resultados se registran en dataset/batch-jobs.json y dataset/sources.json. scripts/transcribe_source.py usa PCM directo, tiempos por palabra y voces provisionales. scripts/extract_embeddings.py extrae vectores de voz por turno, sin afirmar identidad de personaje. scripts/build_index.py genera el índice bruto; scripts/merge_inferred_index.py agrega atribuciones inferidas a partir de evidencia explícita, conservando las ambiguas.

Las huellas de voz de las seis fuentes están guardadas: 1.146 muestras de 256 dimensiones. Son grupos provisionales, no identidades confirmadas. El reproductor usa YouTube.

Escribir abre un guion libre con Homero y conserva la historia anterior para recuperarla. Al escribir, las combinaciones se calculan automáticamente; el botón de cada fila muestra los recortes alternativos. Ejemplo disponible: Homero dice «Marge quiero un pastel», compuesto desde tres videos. Las palabras sin material siguen marcadas en rojo. Los márgenes automáticos usan como máximo la mitad del hueco conocido hasta la palabra vecina, con topes de 100 ms antes y 120 ms después. Si el vecino no está disponible, no se agrega margen. Los ajustes manuales y los tiempos fijados en historias compartidas conservan prioridad. Esto evita ampliar un recorte hacia otra palabra, pero no corrige errores del alineador. La composición por fonemas todavía no está implementada.


## Comparación local de alineadores

Los pilotos `dataset/alignment-pilot` y `dataset/alignment-opening` conservan el mismo audio y texto para comparar Whisper, VoxPopuli español, MMS y Qwen. Los resultados son candidatos, no referencias verificadas. El catálogo no se sobrescribe. `scripts/align_pilot.py` ejecuta los alineadores acústicos; `scripts/compare_aligners.py` valida la salida de Qwen; `scripts/audit_boundaries.py` busca valles de energía como pistas, nunca como verdad automática.

La resolución de análisis no equivale a precisión. Para elegir un modelo hay que comparar sus inicios y finales contra límites revisados escuchando el audio, incluyendo palabras cortas, finales consonánticos y habla enlazada. Evaluar por separado el archivo de audio y la reproducción en YouTube: un buen timestamp no elimina la latencia del iframe.

## Audio continuo local

La reproducción real usa `continuous-audio.mjs` cuando todos los sonidos de la historia tienen audio local. Precarga únicamente los bloques PCM de30segundos necesarios y programa todos los recortes en un único AudioContext. Los silencios explícitos conservan su duración; rampas de3ms reducen clics sin mezclar palabras vecinas. YouTube queda silenciado y sigue el reloj del audio; un iframe detenido no detiene el sonido. El video todavía depende del seek y buffering de YouTube.

`scripts/prepare_playback_audio.py` genera `dataset/playback-audio/manifest.json` y bloques WAV desde los cinco audios locales existentes. Los PCM concatenados fueron verificados idénticos a los originales. GyHdttZ_rIQ no tiene audio local disponible: una historia que lo necesite vuelve al transporte YouTube con aviso. Para servir la reproducción continua hay que conservar estos assets estáticos; no requiere servidor de procesamiento. La caché retiene solo bloques de la historia actual, con un máximo de60bloques por preparación y cuatro descargas simultáneas. Esto mejora continuidad, no la calidad de los timestamps originales.

Actualización: por instrucción del usuario, la app vuelve a reproducir exclusivamente los iframes de YouTube. El transporte de audio local anterior queda como experimento inactivo. Los enlaces v2 guardan referencias al catálogo con comprobación de identidad; se siguen aceptando enlaces v1 autocontenidos.

## Publicación estática con Vite

La versión publicada reproduce únicamente YouTube y comparte el guion mediante enlaces con fragmentos comprimidos. No utiliza una base de datos ni un Worker. Las secciones anteriores documentan experimentos históricos; el audio continuo local está desactivado y no forma parte del build.

Desde un terminal nuevo, con Node.js 22 instalado:

```sh
git clone https://github.com/apresmoi/simpsons.wtf.git
cd simpsons.wtf
npm ci
npm test
npm run build
npm run preview
```

Cada push a main ejecuta los tests, compila con Vite y publica dist en GitHub Pages mediante Actions. Las pull requests solo verifican el build. El catálogo y las formas de onda se incluyen mediante una lista explícita en vite.config.mjs; audios, videos descargados y resultados de procesamiento quedan fuera. Los enlaces existentes v1/v2 siguen siendo compatibles. El destino inicial es https://apresmoi.github.io/simpsons.wtf/; el dominio personalizado no está configurado.

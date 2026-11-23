// Candidatos de búsqueda. No son transcripciones ni material validado para componer.
const form = document.getElementById('videoForm');
const section = document.createElement('details');
section.open = true;
const title = document.createElement('summary');
title.textContent = 'Recopilaciones largas';
section.append(title);
const note = document.createElement('p');
note.className = 'meta';
note.textContent = 'Solo español latino, como se emitía en Argentina. Duraciones y reproducción verificadas; doblaje y voces pendientes de escuchar. Añadir una fuente no genera su transcripción.';
section.append(note);
for (const item of [
  { id: 'GyHdttZ_rIQ', title: 'Compilación mejores momentos', duration: '48:11' },
  { id: '7RAHI3e8yxE', title: 'Mejores momentos, parte 1', duration: '31:10' },
]) {
  const row = document.createElement('p');
  const link = document.createElement('a');
  link.href = `https://www.youtube.com/watch?v=${item.id}`;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = `${item.duration} · ${item.title}`;
  row.append(link, document.createElement('br'));
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Usar esta fuente';
  button.addEventListener('click', () => {
    document.getElementById('videoInput').value = item.id;
    form.requestSubmit();
    document.getElementById('mVideo').value = item.id;
    document.getElementById('jlVideo').value = item.id;
  });
  row.append(button);
  section.append(row);
}
form.closest('details').before(section);

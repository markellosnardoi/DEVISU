// Rubrica: numeri di altri PC con un nome scelto dall'utente. Resta solo su questo PC.
const fs = require('node:fs');
const path = require('node:path');

const MAX = 500;
const validId = (id) => typeof id === 'string' && /^\d{9}$/.test(id);
const cleanName = (name) => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 40) : '');
const sort = (list) => list.sort((a, b) => a.name.localeCompare(b.name, 'it', { numeric: true }) || a.id.localeCompare(b.id));

class Contacts {
  constructor(file) {
    this.file = file;
    this.list = [];
    if (!fs.existsSync(file)) return;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (!Array.isArray(data)) throw new Error('formato non valido');
      const byId = new Map();
      for (const c of data) {
        const name = cleanName(c?.name);
        if (validId(c?.id) && name) byId.set(c.id, { id: c.id, name });
      }
      this.list = sort([...byId.values()]);
    } catch (e) {
      fs.copyFileSync(file, file + '.errato'); // non perdere una rubrica rovinata o scritta a mano
      console.error('rubrica.json non leggibile, copiata in rubrica.json.errato:', e.message);
    }
  }

  // `old`: numero della voce da modificare, se il numero cambia o si vuole rinominarla.
  save({ old, id, name } = {}) {
    name = cleanName(name);
    if (!validId(id) || !name) throw new Error('voce non valida');
    if (id !== old && this.list.some((c) => c.id === id)) throw new Error('numero già in rubrica');
    const rest = this.list.filter((c) => c.id !== id && c.id !== old);
    if (rest.length >= MAX) throw new Error('rubrica piena');
    return this.#write(sort([...rest, { id, name }]));
  }

  remove(id) { return this.#write(this.list.filter((c) => c.id !== id)); }

  // Prima un file provvisorio, poi il cambio di nome: un'interruzione non lascia una rubrica a metà.
  #write(list) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(list, null, 2));
    fs.renameSync(this.file + '.tmp', this.file);
    this.list = list;
    return list;
  }
}

module.exports = { Contacts };

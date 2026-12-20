import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

/* ============================================================
   НАСТРОЙКИ
   ============================================================ */
const SUPABASE_URL = 'https://cgvgnvtocyohlkgddcax.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_L7zGwqHzd0bNObLUa1VkVw_YLsjh1mQ';

const CLOUDINARY_CLOUD_NAME = 'yggrqvef';
const CLOUDINARY_UPLOAD_PRESET = 'safaviyye_gallery';

const BUCKET = 'character-gallery';
const MAX_FILE_SIZE = 15 * 1024 * 1024;

/* ID персонажа берём из data-character на теге <script> */
const currentScript = document.querySelector('script[src*="gallery.js"][data-character]');
const CHARACTER_ID = currentScript?.dataset.character || document.body.dataset.character || '';
const CHARACTER_LOGIN_EMAIL =
    currentScript?.dataset.email || `character-${CHARACTER_ID}@characters.invalid`;
const ORDER_STORAGE_KEY = `gallery_order_${CHARACTER_ID}`;

/* ============================================================
   DOM
   ============================================================ */
const galleryElements = {
    drawerTab:      document.getElementById('galleryDrawerTab'),
    drawerClose:    document.getElementById('galleryDrawerClose'),
    backdrop:       document.getElementById('galleryBackdrop'),
    countBadge:     document.getElementById('galleryCountBadge'),
    showcaseHost:   document.getElementById('galleryShowcaseHost'),
    loginButton:    document.getElementById('galleryLoginButton'),
    logoutButton:   document.getElementById('galleryLogoutButton'),
    loginPanel:     document.getElementById('galleryLoginPanel'),
    editorPanel:    document.getElementById('galleryEditorPanel'),
    password:       document.getElementById('galleryPassword'),
    enterButton:    document.getElementById('galleryEnterButton'),
    loginStatus:    document.getElementById('galleryLoginStatus'),
    files:          document.getElementById('galleryFiles'),
    filesLabel:     document.getElementById('galleryFilesLabel'),
    caption:        document.getElementById('galleryCaption'),
    uploadButton:   document.getElementById('galleryUploadButton'),
    uploadStatus:   document.getElementById('galleryUploadStatus')
};

/* ============================================================
   СОСТОЯНИЕ
   ============================================================ */
let supabase = null;
let isOwner = false;
let galleryPhotos = [];
let activeSlideIndex = 0;
let editingCaptionPhotoId = null;
let editingFocusPhotoId = null;
let draggedPhotoId = null;
let supportsSortOrderColumn = true;

/* Координаты фокуса и живое превью при загрузке новых фото */
let uploadFocusX = 50;
let uploadFocusY = 20;
let uploadPreviewObjectUrl = null;

/* ============================================================
   УТИЛИТЫ
   ============================================================ */
function setStatus(element, text, type = '') {
    if (!element) return;
    element.textContent = text;
    element.className = 'gallery-status' + (type ? ' ' + type : '');
}

function clampPercent(val, fallback = 50) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, Math.round(n)));
}

/* Читаем фокус из URL-хэша (#fx=75&fy=20) или возвращаем дефолт */
function parsePhotoFocus(storagePath, isLandscape = false) {
    const defaultY = isLandscape ? 50 : 18;
    if (!storagePath) return { x: 50, y: defaultY, hasCustom: false };

    const hashIndex = storagePath.indexOf('#');
    if (hashIndex === -1) return { x: 50, y: defaultY, hasCustom: false };

    const params = new URLSearchParams(storagePath.slice(hashIndex + 1));
    if (!params.has('fx') && !params.has('fy')) {
        return { x: 50, y: defaultY, hasCustom: false };
    }

    return {
        x: clampPercent(params.get('fx'), 50),
        y: clampPercent(params.get('fy'), defaultY),
        hasCustom: true
    };
}

function buildPathWithFocus(storagePath, x, y) {
    const base = String(storagePath || '').split('#')[0];
    return `${base}#fx=${clampPercent(x, 50)}&fy=${clampPercent(y, 20)}`;
}

function readLocalOrder() {
    try {
        const raw = localStorage.getItem(ORDER_STORAGE_KEY);
        const parsed = JSON.parse(raw || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function saveLocalOrder(photos) {
    try {
        localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(photos.map(p => p.id)));
    } catch {}
}

function applySavedOrder(rows) {
    const localIds = readLocalOrder();
    const indexMap = new Map(localIds.map((id, idx) => [id, idx]));

    return [...rows].sort((a, b) => {
        const aOrder = typeof a.sort_order === 'number' ? a.sort_order : 0;
        const bOrder = typeof b.sort_order === 'number' ? b.sort_order : 0;
        if (aOrder !== bOrder) return aOrder - bOrder;

        const aLocal = indexMap.has(a.id) ? indexMap.get(a.id) : Number.MAX_SAFE_INTEGER;
        const bLocal = indexMap.has(b.id) ? indexMap.get(b.id) : Number.MAX_SAFE_INTEGER;
        if (aLocal !== bLocal) return aLocal - bLocal;

        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
}

function renderUploadPreview() {
    const panel = galleryElements.editorPanel;
    const focusWrap = document.getElementById('galleryUploadFocusWrap');
    if (!panel || !focusWrap) return;

    let previewBox = document.getElementById('galleryUploadPreviewBox');
    if (!previewBox) {
        previewBox = document.createElement('div');
        previewBox.id = 'galleryUploadPreviewBox';
        previewBox.style.cssText = [
            'width: 100%',
            'max-width: 260px',
            'aspect-ratio: 3 / 4',
            'margin: 0 auto 10px',
            'border-radius: 6px',
            'overflow: hidden',
            'border: 1px solid var(--line-strong)',
            'background: #070709',
            'display: none',
            'position: relative'
        ].join(';');

        const img = document.createElement('img');
        img.id = 'galleryUploadPreviewImg';
        img.alt = 'Предпросмотр кадра';
        img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;transition:object-position 0.12s ease;';
        previewBox.appendChild(img);

        focusWrap.prepend(previewBox);
    }

    const img = document.getElementById('galleryUploadPreviewImg');
    if (!uploadPreviewObjectUrl) {
        previewBox.style.display = 'none';
        img.removeAttribute('src');
        return;
    }

    previewBox.style.display = 'block';
    img.src = uploadPreviewObjectUrl;
    img.style.objectPosition = `${uploadFocusX}% ${uploadFocusY}%`;
}

function updateSelectedFilesLabel() {
    if (!galleryElements.files || !galleryElements.filesLabel) return;
    const files = Array.from(galleryElements.files.files || []);

    if (uploadPreviewObjectUrl) {
        URL.revokeObjectURL(uploadPreviewObjectUrl);
        uploadPreviewObjectUrl = null;
    }

    if (!files.length) {
        galleryElements.filesLabel.textContent = 'Файлы не выбраны';
        galleryElements.filesLabel.classList.remove('has-files');
        renderUploadPreview();
        return;
    }

    uploadPreviewObjectUrl = URL.createObjectURL(files[0]);
    galleryElements.filesLabel.textContent = files.length === 1
        ? files[0].name
        : `Выбрано файлов: ${files.length} (превью 1-го)`;
    galleryElements.filesLabel.classList.add('has-files');
    renderUploadPreview();
}

function syncGalleryTabPlacement() {
    const tab = galleryElements.drawerTab;
    const treasuryCard = document.querySelector('.sheet-sidebar .treasury-card');
    if (!tab || !treasuryCard) return;

    if (window.matchMedia('(max-width: 900px)').matches) {
        if (tab.previousElementSibling !== treasuryCard) {
            treasuryCard.insertAdjacentElement('afterend', tab);
        }
    } else if (tab.parentElement !== document.body) {
        const backdrop = document.getElementById('galleryBackdrop');
        if (backdrop) document.body.insertBefore(tab, backdrop);
        else document.body.appendChild(tab);
    }
}

function publicImageUrl(storagePath) {
    if (!storagePath) return '';
    const cleanPath = storagePath.split('#')[0];
    if (cleanPath.startsWith('http://') || cleanPath.startsWith('https://')) {
        return cleanPath;
    }
    return supabase.storage.from(BUCKET).getPublicUrl(cleanPath).data.publicUrl;
}

/* ============================================================
   БЛОК ВЫБОРА ПОЗИЦИИ И ПРЕВЬЮ В ФОРМЕ ЗАГРУЗКИ
   ============================================================ */
function initUploadFocusControls() {
    const panel = galleryElements.editorPanel;
    const uploadBtn = galleryElements.uploadButton;
    if (!panel || !uploadBtn || document.getElementById('galleryUploadFocusWrap')) return;

    const wrap = document.createElement('div');
    wrap.id = 'galleryUploadFocusWrap';
    wrap.className = 'muraqqa-frame-pos-controls';
    wrap.style.margin = '10px 0 6px';
    wrap.style.textAlign = 'left';

    wrap.innerHTML = `
        <div class="muraqqa-pos-title">
            <span>Позиция в рамке при загрузке</span>
            <span id="uploadFocusVal">50% / 20%</span>
        </div>
        <div class="muraqqa-pos-presets">
            <button type="button" class="muraqqa-pos-btn" data-fx="15" data-fy="20">Лево</button>
            <button type="button" class="muraqqa-pos-btn" data-fx="50" data-fy="20">Верх-центр</button>
            <button type="button" class="muraqqa-pos-btn" data-fx="50" data-fy="50">Центр</button>
            <button type="button" class="muraqqa-pos-btn" data-fx="85" data-fy="20">Право</button>
        </div>
        <div class="muraqqa-pos-sliders">
            <label class="muraqqa-pos-slider-wrap">
                <span>← Горизонталь →</span>
                <input type="range" id="uploadSliderX" min="0" max="100" value="50">
            </label>
            <label class="muraqqa-pos-slider-wrap">
                <span>↑ Вертикаль ↓</span>
                <input type="range" id="uploadSliderY" min="0" max="100" value="20">
            </label>
        </div>
    `;

    panel.insertBefore(wrap, uploadBtn);

    const sliderX = wrap.querySelector('#uploadSliderX');
    const sliderY = wrap.querySelector('#uploadSliderY');
    const valSpan = wrap.querySelector('#uploadFocusVal');

    function syncUploadFocus(x, y) {
        uploadFocusX = clampPercent(x, 50);
        uploadFocusY = clampPercent(y, 20);
        sliderX.value = uploadFocusX;
        sliderY.value = uploadFocusY;
        valSpan.textContent = `${uploadFocusX}% / ${uploadFocusY}%`;
        renderUploadPreview();
    }

    sliderX.addEventListener('input', () => syncUploadFocus(sliderX.value, sliderY.value));
    sliderY.addEventListener('input', () => syncUploadFocus(sliderX.value, sliderY.value));

    wrap.querySelectorAll('.muraqqa-pos-btn').forEach(btn => {
        btn.addEventListener('click', () => syncUploadFocus(btn.dataset.fx, btn.dataset.fy));
    });

    renderUploadPreview();
}

/* ============================================================
   СОСТОЯНИЕ ГАЛЕРЕИ
   ============================================================ */
function showGalleryState() {
    if (!isOwner) {
        editingCaptionPhotoId = null;
        editingFocusPhotoId = null;
    }
    if (galleryElements.loginButton)  galleryElements.loginButton.hidden = isOwner;
    if (galleryElements.logoutButton) galleryElements.logoutButton.hidden = !isOwner;
    if (galleryElements.loginPanel)   galleryElements.loginPanel.hidden = true;
    if (galleryElements.editorPanel)  galleryElements.editorPanel.hidden = !isOwner;
    renderGallery();
}

function stepGallerySlide(delta) {
    if (!galleryPhotos.length) return;
    editingCaptionPhotoId = null;
    editingFocusPhotoId = null;
    activeSlideIndex = (activeSlideIndex + delta + galleryPhotos.length) % galleryPhotos.length;
    renderGallery();
}
window.stepGallerySlide = stepGallerySlide;

/* ============================================================
   ПОДПИСЬ, ПОЗИЦИЯ И ПОРЯДОК
   ============================================================ */
async function updatePhotoCaption(photo, nextCaption, saveButton) {
    if (!isOwner || !supabase) return;

    const cleanCaption = nextCaption.trim().slice(0, 150);
    if (saveButton) saveButton.disabled = true;

    const { error } = await supabase
        .from('character_gallery_photos')
        .update({ caption: cleanCaption })
        .eq('id', photo.id)
        .eq('character_id', CHARACTER_ID);

    if (error) {
        console.error('Caption update error:', error);
        if (saveButton) saveButton.disabled = false;
        setStatus(galleryElements.uploadStatus, 'Не удалось сохранить описание: ' + error.message, 'error');
        return;
    }

    galleryPhotos = galleryPhotos.map(item =>
        String(item.id) === String(photo.id) ? { ...item, caption: cleanCaption } : item
    );
    editingCaptionPhotoId = null;
    setStatus(galleryElements.uploadStatus, '✓ Описание кадра обновлено.', 'success');
    renderGallery();
}

async function updatePhotoFocus(photo, nextX, nextY, saveButton) {
    if (!isOwner || !supabase) return;

    const nextStoragePath = buildPathWithFocus(photo.storage_path, nextX, nextY);
    if (saveButton) saveButton.disabled = true;

    const { error } = await supabase
        .from('character_gallery_photos')
        .update({ storage_path: nextStoragePath })
        .eq('id', photo.id)
        .eq('character_id', CHARACTER_ID);

    if (error) {
        console.error('Focus update error:', error);
        if (saveButton) saveButton.disabled = false;
        setStatus(galleryElements.uploadStatus, 'Не удалось сохранить позицию: ' + error.message, 'error');
        return;
    }

    galleryPhotos = galleryPhotos.map(item =>
        String(item.id) === String(photo.id) ? { ...item, storage_path: nextStoragePath } : item
    );
    editingFocusPhotoId = null;
    setStatus(galleryElements.uploadStatus, '✓ Позиция кадра в рамке сохранена для всех.', 'success');
    renderGallery();
}

async function persistGalleryOrder(nextPhotos) {
    galleryPhotos = nextPhotos.map((photo, idx) => ({
        ...photo,
        sort_order: idx + 1
    }));
    saveLocalOrder(galleryPhotos);
    renderGallery();

    if (!supportsSortOrderColumn || !supabase) return;

    const updates = galleryPhotos.map(photo =>
        supabase
            .from('character_gallery_photos')
            .update({ sort_order: photo.sort_order })
            .eq('id', photo.id)
            .eq('character_id', CHARACTER_ID)
    );

    const results = await Promise.all(updates);
    const failed = results.find(r => r.error);

    if (failed) {
        if (String(failed.error.message || '').toLowerCase().includes('sort_order')) {
            supportsSortOrderColumn = false;
        }
        setStatus(galleryElements.uploadStatus, 'Порядок сохранён локально.', '');
    } else {
        setStatus(galleryElements.uploadStatus, '✓ Порядок кадров сохранён.', 'success');
    }
}

async function moveGalleryPhoto(fromIndex, toIndex) {
    if (!isOwner) return;
    if (toIndex < 0 || toIndex >= galleryPhotos.length || fromIndex === toIndex) return;

    editingCaptionPhotoId = null;
    editingFocusPhotoId = null;
    const copy = [...galleryPhotos];
    const [moved] = copy.splice(fromIndex, 1);
    copy.splice(toIndex, 0, moved);
    activeSlideIndex = toIndex;
    await persistGalleryOrder(copy);
}

/* ============================================================
   РЕНДЕР (МУРАККАА)
   ============================================================ */
function renderGallery() {
    const host = galleryElements.showcaseHost;
    const total = galleryPhotos.length;

    if (galleryElements.countBadge) {
        galleryElements.countBadge.textContent = String(total);
    }
    if (!host) return;

    host.replaceChildren();

    if (!total) {
        const empty = document.createElement('div');
        empty.className = 'gallery-empty';
        empty.textContent = 'В шкатулке пока нет кадров. Здесь появятся портреты и сцены персонажа.';
        host.appendChild(empty);
        return;
    }

    if (activeSlideIndex >= total) activeSlideIndex = 0;

    const current = galleryPhotos[activeSlideIndex];
    const currentUrl = publicImageUrl(current.storage_path);
    const savedFocus = parsePhotoFocus(current.storage_path, false);
    const isEditingCaption = isOwner && String(editingCaptionPhotoId) === String(current.id);
    const isEditingFocus = isOwner && String(editingFocusPhotoId) === String(current.id);

    const diptych = document.createElement('div');
    diptych.className = 'muraqqa-diptych';

    /* Левая створка */
    const archFrame = document.createElement('div');
    archFrame.className = 'muraqqa-arch-frame';

    const archInner = document.createElement('div');
    archInner.className = 'muraqqa-arch-inner';

    const media = document.createElement('div');
    media.className = 'muraqqa-media';

    const image = document.createElement('img');
    image.src = currentUrl;
    image.alt = current.caption || 'Фотография персонажа';

    if (savedFocus.hasCustom) {
        image.classList.add('has-custom-pos');
        image.style.setProperty('--focus-x', `${savedFocus.x}%`);
        image.style.setProperty('--focus-y', `${savedFocus.y}%`);
        image.style.objectPosition = `${savedFocus.x}% ${savedFocus.y}%`;
    }

    image.addEventListener('load', () => {
        if (image.naturalWidth && image.naturalHeight) {
            const isLandscape = image.naturalWidth > image.naturalHeight * 1.35;
            media.classList.toggle('is-landscape', isLandscape);
            if (!savedFocus.hasCustom) {
                image.style.objectPosition = isLandscape ? '50% 50%' : '50% 18%';
            }
        }
    });
    image.addEventListener('click', () => {
        if (image.dataset.skipNextLightbox === '1') {
            delete image.dataset.skipNextLightbox;
            return;
        }
        openGalleryLightbox(currentUrl, current.caption || '');
    });

    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'muraqqa-zoom-btn';
    zoomBtn.textContent = 'Во весь экран';
    zoomBtn.addEventListener('click', () => openGalleryLightbox(currentUrl, current.caption || ''));

    media.append(image, zoomBtn);
    archInner.appendChild(media);
    archFrame.appendChild(archInner);

    /* Правая створка */
    const side = document.createElement('div');
    side.className = 'muraqqa-side';

    const folio = document.createElement('div');
    folio.className = 'muraqqa-folio';

    const folioHead = document.createElement('div');
    folioHead.className = 'muraqqa-folio-head';

    /* АРАБСКИЕ ЦИФРЫ */
    const counterLabel = document.createElement('span');
    counterLabel.className = 'muraqqa-roman';
    counterLabel.textContent = `Лист ${activeSlideIndex + 1} / ${total}`;

    const arrows = document.createElement('div');
    arrows.className = 'muraqqa-arrows';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'muraqqa-arrow';
    prevBtn.textContent = '←';
    prevBtn.disabled = total <= 1;
    prevBtn.setAttribute('aria-label', 'Предыдущий кадр');
    prevBtn.addEventListener('click', () => stepGallerySlide(-1));

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'muraqqa-arrow';
    nextBtn.textContent = '→';
    nextBtn.disabled = total <= 1;
    nextBtn.setAttribute('aria-label', 'Следующий кадр');
    nextBtn.addEventListener('click', () => stepGallerySlide(1));

    arrows.append(prevBtn, nextBtn);
    folioHead.append(counterLabel, arrows);
    folio.appendChild(folioHead);

    if (isEditingCaption) {
        const editorWrap = document.createElement('div');
        editorWrap.className = 'muraqqa-caption-editor';

        const textarea = document.createElement('textarea');
        textarea.className = 'muraqqa-caption-textarea';
        textarea.maxLength = 150;
        textarea.placeholder = 'Введите описание кадра (оставьте пустым, чтобы убрать подпись)...';
        textarea.value = current.caption || '';

        const editorActions = document.createElement('div');
        editorActions.className = 'muraqqa-caption-editor-actions';

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'muraqqa-caption-save';
        saveBtn.textContent = 'Сохранить';
        saveBtn.addEventListener('click', () => updatePhotoCaption(current, textarea.value, saveBtn));

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'muraqqa-caption-cancel';
        cancelBtn.textContent = 'Отмена';
        cancelBtn.addEventListener('click', () => {
            editingCaptionPhotoId = null;
            renderGallery();
        });

        textarea.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault();
                updatePhotoCaption(current, textarea.value, saveBtn);
            } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                editingCaptionPhotoId = null;
                renderGallery();
            }
        });

        editorActions.append(saveBtn, cancelBtn);
        editorWrap.append(textarea, editorActions);
        folio.appendChild(editorWrap);

        requestAnimationFrame(() => {
            textarea.focus();
            textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        });
    } else {
        const captionEl = document.createElement('p');
        captionEl.className = 'muraqqa-caption' + (current.caption ? '' : ' is-empty');
        captionEl.textContent = current.caption || 'Без подписи';
        folio.appendChild(captionEl);
    }

    if (isOwner) {
        if (!isEditingCaption) {
            const editCaptionBtn = document.createElement('button');
            editCaptionBtn.type = 'button';
            editCaptionBtn.className = 'muraqqa-edit-caption-btn';
            editCaptionBtn.textContent = '✎ Изменить описание';
            editCaptionBtn.addEventListener('click', () => {
                editingCaptionPhotoId = current.id;
                editingFocusPhotoId = null;
                renderGallery();
            });
            folio.appendChild(editCaptionBtn);
        }

        /* Редактор позиции кадра в рамке */
        if (isEditingFocus) {
            let tempX = savedFocus.x;
            let tempY = savedFocus.y;

            const focusBox = document.createElement('div');
            focusBox.className = 'muraqqa-frame-pos-controls';
            focusBox.innerHTML = `
                <div class="muraqqa-pos-title">
                    <span>Позиция в рамке</span>
                    <span id="liveFocusVal">${tempX}% / ${tempY}%</span>
                </div>
                <div class="muraqqa-pos-hint" style="font-size:12px;opacity:.75;margin:0 0 8px;">Перетаскивайте фотографию в самой рамке или используйте ползунки ниже.</div>
                <div class="muraqqa-pos-presets">
                    <button type="button" class="muraqqa-pos-btn" data-fx="15" data-fy="20">Лево</button>
                    <button type="button" class="muraqqa-pos-btn" data-fx="50" data-fy="20">Верх</button>
                    <button type="button" class="muraqqa-pos-btn" data-fx="50" data-fy="50">Центр</button>
                    <button type="button" class="muraqqa-pos-btn" data-fx="85" data-fy="20">Право</button>
                </div>
                <div class="muraqqa-pos-sliders">
                    <label class="muraqqa-pos-slider-wrap">
                        <span>← Горизонталь →</span>
                        <input type="range" id="liveSliderX" min="0" max="100" value="${tempX}">
                    </label>
                    <label class="muraqqa-pos-slider-wrap">
                        <span>↑ Вертикаль ↓</span>
                        <input type="range" id="liveSliderY" min="0" max="100" value="${tempY}">
                    </label>
                </div>
                <div class="muraqqa-caption-editor-actions" style="margin-top: 4px;">
                    <button type="button" class="muraqqa-caption-save" id="saveFocusBtn">Сохранить</button>
                    <button type="button" class="muraqqa-caption-cancel" id="cancelFocusBtn">Отмена</button>
                </div>
            `;

            const sliderX = focusBox.querySelector('#liveSliderX');
            const sliderY = focusBox.querySelector('#liveSliderY');
            const valLabel = focusBox.querySelector('#liveFocusVal');
            const saveFocusBtn = focusBox.querySelector('#saveFocusBtn');
            const cancelFocusBtn = focusBox.querySelector('#cancelFocusBtn');

            function previewFocus(x, y) {
                tempX = clampPercent(x, 50);
                tempY = clampPercent(y, 20);
                sliderX.value = tempX;
                sliderY.value = tempY;
                valLabel.textContent = `${tempX}% / ${tempY}%`;
                image.classList.add('has-custom-pos');
                image.style.setProperty('--focus-x', `${tempX}%`);
                image.style.setProperty('--focus-y', `${tempY}%`);
                image.style.objectPosition = `${tempX}% ${tempY}%`;
            }

            /* Можно двигать уже загруженное фото прямо внутри арки мышью или пальцем. */
            let pointerStart = null;
            let movedByPointer = false;
            image.style.cursor = 'grab';
            image.style.touchAction = 'none';
            image.style.userSelect = 'none';

            image.addEventListener('pointerdown', event => {
                if (event.button !== undefined && event.button !== 0) return;
                const rect = media.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                pointerStart = {
                    id: event.pointerId,
                    x: event.clientX,
                    y: event.clientY,
                    focusX: tempX,
                    focusY: tempY,
                    width: rect.width,
                    height: rect.height
                };
                movedByPointer = false;
                image.style.cursor = 'grabbing';
                image.setPointerCapture?.(event.pointerId);
                event.preventDefault();
            });

            image.addEventListener('pointermove', event => {
                if (!pointerStart || pointerStart.id !== event.pointerId) return;
                const dx = event.clientX - pointerStart.x;
                const dy = event.clientY - pointerStart.y;
                if (Math.abs(dx) + Math.abs(dy) > 2) movedByPointer = true;
                previewFocus(
                    pointerStart.focusX - (dx / pointerStart.width) * 100,
                    pointerStart.focusY - (dy / pointerStart.height) * 100
                );
                event.preventDefault();
            });

            function finishFocusDrag(event) {
                if (!pointerStart || (event && pointerStart.id !== event.pointerId)) return;
                pointerStart = null;
                image.style.cursor = 'grab';
                if (movedByPointer) {
                    image.dataset.skipNextLightbox = '1';
                    setTimeout(() => { delete image.dataset.skipNextLightbox; }, 0);
                }
            }

            image.addEventListener('pointerup', finishFocusDrag);
            image.addEventListener('pointercancel', finishFocusDrag);
            image.addEventListener('lostpointercapture', finishFocusDrag);

            sliderX.addEventListener('input', () => previewFocus(sliderX.value, sliderY.value));
            sliderY.addEventListener('input', () => previewFocus(sliderX.value, sliderY.value));

            focusBox.querySelectorAll('.muraqqa-pos-btn').forEach(btn => {
                btn.addEventListener('click', () => previewFocus(btn.dataset.fx, btn.dataset.fy));
            });

            saveFocusBtn.addEventListener('click', () =>
                updatePhotoFocus(current, tempX, tempY, saveFocusBtn)
            );
            cancelFocusBtn.addEventListener('click', () => {
                editingFocusPhotoId = null;
                renderGallery();
            });

            folio.appendChild(focusBox);
        } else {
            const editFocusBtn = document.createElement('button');
            editFocusBtn.type = 'button';
            editFocusBtn.className = 'muraqqa-edit-caption-btn';
            editFocusBtn.textContent = '⌖ Позиция в рамке';
            editFocusBtn.addEventListener('click', () => {
                editingFocusPhotoId = current.id;
                editingCaptionPhotoId = null;
                renderGallery();
            });
            folio.appendChild(editFocusBtn);
        }

        if (total > 1) {
            const ownerActions = document.createElement('div');
            ownerActions.className = 'muraqqa-owner-actions';

            const earlierBtn = document.createElement('button');
            earlierBtn.type = 'button';
            earlierBtn.className = 'muraqqa-order-btn';
            earlierBtn.textContent = '← Раньше';
            earlierBtn.disabled = activeSlideIndex === 0;
            earlierBtn.addEventListener('click', () =>
                moveGalleryPhoto(activeSlideIndex, activeSlideIndex - 1)
            );

            const laterBtn = document.createElement('button');
            laterBtn.type = 'button';
            laterBtn.className = 'muraqqa-order-btn';
            laterBtn.textContent = 'Позже →';
            laterBtn.disabled = activeSlideIndex === total - 1;
            laterBtn.addEventListener('click', () =>
                moveGalleryPhoto(activeSlideIndex, activeSlideIndex + 1)
            );

            ownerActions.append(earlierBtn, laterBtn);
            folio.appendChild(ownerActions);
        }

        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'gallery-delete';
        deleteButton.textContent = 'Удалить этот кадр';
        deleteButton.addEventListener('click', () => deleteGalleryPhoto(current, deleteButton));
        folio.appendChild(deleteButton);
    }

    side.appendChild(folio);

    /* Миниатюры */
    if (total > 1) {
        const stackBlock = document.createElement('div');

        const stackLabel = document.createElement('div');
        stackLabel.className = 'muraqqa-stack-label';
        stackLabel.textContent = isOwner
            ? 'Все образы (перетащите для порядка)'
            : 'Все образы';

        const stack = document.createElement('div');
        stack.className = 'muraqqa-stack';

        galleryPhotos.forEach((photo, idx) => {
            const thumbBtn = document.createElement('button');
            thumbBtn.type = 'button';
            thumbBtn.className = 'muraqqa-thumb' + (idx === activeSlideIndex ? ' active' : '');
            thumbBtn.title = photo.caption || `Кадр ${idx + 1}`;
            thumbBtn.draggable = isOwner;

            const thumbImg = document.createElement('img');
            thumbImg.src = publicImageUrl(photo.storage_path);
            thumbImg.alt = photo.caption || `Кадр ${idx + 1}`;
            thumbImg.loading = 'lazy';

            const thumbFocus = parsePhotoFocus(photo.storage_path, false);
            if (thumbFocus.hasCustom) {
                thumbImg.style.objectPosition = `${thumbFocus.x}% ${thumbFocus.y}%`;
            }

            thumbBtn.appendChild(thumbImg);

            thumbBtn.addEventListener('click', () => {
                editingCaptionPhotoId = null;
                editingFocusPhotoId = null;
                activeSlideIndex = idx;
                renderGallery();
            });

            if (isOwner) {
                thumbBtn.addEventListener('dragstart', event => {
                    draggedPhotoId = photo.id;
                    thumbBtn.classList.add('is-dragging');
                    if (event.dataTransfer) {
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', String(photo.id));
                    }
                });

                thumbBtn.addEventListener('dragover', event => {
                    event.preventDefault();
                    if (draggedPhotoId && draggedPhotoId !== photo.id) {
                        thumbBtn.classList.add('drag-over');
                    }
                });

                thumbBtn.addEventListener('dragleave', () => {
                    thumbBtn.classList.remove('drag-over');
                });

                thumbBtn.addEventListener('drop', async event => {
                    event.preventDefault();
                    thumbBtn.classList.remove('drag-over');
                    const sourceId = draggedPhotoId || event.dataTransfer?.getData('text/plain');
                    if (!sourceId || sourceId === photo.id) return;

                    const fromIndex = galleryPhotos.findIndex(
                        item => String(item.id) === String(sourceId)
                    );
                    if (fromIndex !== -1 && fromIndex !== idx) {
                        await moveGalleryPhoto(fromIndex, idx);
                    }
                });

                thumbBtn.addEventListener('dragend', () => {
                    draggedPhotoId = null;
                    stack.querySelectorAll('.muraqqa-thumb').forEach(el => {
                        el.classList.remove('is-dragging', 'drag-over');
                    });
                });
            }

            stack.appendChild(thumbBtn);
        });

        stackBlock.append(stackLabel, stack);
        side.appendChild(stackBlock);
    }

    diptych.append(archFrame, side);
    host.appendChild(diptych);
}

/* ============================================================
   ЛАЙТБОКС
   ============================================================ */
function openGalleryLightbox(src, caption) {
    let lightbox = document.getElementById('galleryLightbox');

    if (!lightbox) {
        lightbox = document.createElement('div');
        lightbox.id = 'galleryLightbox';
        lightbox.className = 'gallery-lightbox';
        lightbox.hidden = true;

        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'gallery-lightbox-close';
        close.textContent = '×';
        close.setAttribute('aria-label', 'Закрыть фотографию');
        close.addEventListener('click', () => { lightbox.hidden = true; });

        const image = document.createElement('img');
        image.id = 'galleryLargeImage';
        image.alt = '';

        const text = document.createElement('p');
        text.id = 'galleryLargeCaption';
        text.className = 'gallery-lightbox-caption';

        lightbox.append(close, image, text);
        lightbox.addEventListener('click', event => {
            if (event.target === lightbox) lightbox.hidden = true;
        });

        document.body.appendChild(lightbox);
    }

    document.getElementById('galleryLargeImage').src = src;
    document.getElementById('galleryLargeCaption').textContent = caption || '';
    lightbox.hidden = false;
}

/* ============================================================
   ЗАГРУЗКА ФОТО ИЗ SUPABASE
   ============================================================ */
async function loadGallery() {
    if (!supabase) return;

    let query = supabase
        .from('character_gallery_photos')
        .select('*')
        .eq('character_id', CHARACTER_ID);

    if (supportsSortOrderColumn) {
        query = query
            .order('sort_order', { ascending: true })
            .order('created_at', { ascending: false });
    } else {
        query = query.order('created_at', { ascending: false });
    }

    let { data, error } = await query;

    if (error && supportsSortOrderColumn) {
        supportsSortOrderColumn = false;
        ({ data, error } = await supabase
            .from('character_gallery_photos')
            .select('id, character_id, storage_path, caption, created_at')
            .eq('character_id', CHARACTER_ID)
            .order('created_at', { ascending: false }));
    }

    if (error) {
        console.error('Gallery load error:', error);
        if (galleryElements.showcaseHost) {
            galleryElements.showcaseHost.innerHTML = '';
            const empty = document.createElement('div');
            empty.className = 'gallery-empty';
            empty.textContent = 'Не удалось загрузить галерею. Проверьте настройки Supabase.';
            galleryElements.showcaseHost.appendChild(empty);
        }
        return;
    }

    galleryPhotos = applySavedOrder(data || []);
    activeSlideIndex = 0;
    editingCaptionPhotoId = null;
    editingFocusPhotoId = null;
    renderGallery();
}

/* ============================================================
   ВЛАДЕЛЕЦ
   ============================================================ */
async function checkCurrentOwner() {
    if (!supabase) return false;

    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError || !sessionData.session) return false;

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) return false;

    const { data: accessRow, error: accessError } = await supabase
        .from('character_gallery_access')
        .select('character_id')
        .eq('character_id', CHARACTER_ID)
        .eq('user_id', userData.user.id)
        .maybeSingle();

    if (accessError) {
        console.error('Owner check error:', accessError);
        return false;
    }

    return !!accessRow;
}

async function loginToGallery() {
    if (!supabase) return;

    const password = galleryElements.password?.value || '';

    if (!password) {
        setStatus(galleryElements.loginStatus, 'Введите пароль персонажа.', 'error');
        return;
    }

    if (galleryElements.enterButton) galleryElements.enterButton.disabled = true;
    setStatus(galleryElements.loginStatus, 'Проверяем пароль...');

    try {
        await supabase.auth.signOut();

        const { error } = await supabase.auth.signInWithPassword({
            email: CHARACTER_LOGIN_EMAIL,
            password
        });

        if (error) throw error;

        const ownershipConfirmed = await checkCurrentOwner();
        if (!ownershipConfirmed) {
            await supabase.auth.signOut();
            throw new Error('Эта учётная запись не привязана к данной анкете.');
        }

        isOwner = true;
        if (galleryElements.password) galleryElements.password.value = '';
        setStatus(galleryElements.loginStatus, 'Доступ подтверждён.', 'success');
        showGalleryState();
        await loadGallery();
    } catch (error) {
        console.error('Gallery login error:', error);
        setStatus(
            galleryElements.loginStatus,
            error.message === 'Invalid login credentials'
                ? 'Неверный пароль.'
                : (error.message || 'Не удалось войти. Проверьте настройки.'),
            'error'
        );
    } finally {
        if (galleryElements.enterButton) galleryElements.enterButton.disabled = false;
    }
}

async function logoutFromGallery() {
    if (supabase) await supabase.auth.signOut();
    isOwner = false;
    editingCaptionPhotoId = null;
    editingFocusPhotoId = null;
    showGalleryState();
}

/* ============================================================
   ЗАГРУЗКА В CLOUDINARY + SUPABASE
   ============================================================ */
async function uploadGalleryPhotos() {
    if (!isOwner || !supabase) return;

    const files = Array.from(galleryElements.files?.files || []);

    if (!files.length) {
        setStatus(galleryElements.uploadStatus, 'Сначала выберите фотографии.', 'error');
        return;
    }

    const invalid = files.find(file =>
        !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type) ||
        file.size > MAX_FILE_SIZE
    );

    if (invalid) {
        setStatus(
            galleryElements.uploadStatus,
            invalid.size > MAX_FILE_SIZE
                ? 'Файл «' + invalid.name + '» превышает 15 МБ.'
                : 'Формат файла «' + invalid.name + '» не поддерживается.',
            'error'
        );
        return;
    }

    const caption = galleryElements.caption?.value.trim() || '';
    if (galleryElements.uploadButton) galleryElements.uploadButton.disabled = true;

    let uploadedCount = 0;
    const errors = [];

    const cloudinaryUrl = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`;

    for (const file of files) {
        setStatus(
            galleryElements.uploadStatus,
            'Загрузка ' + (uploadedCount + 1) + ' из ' + files.length + '...'
        );

        const formData = new FormData();
        formData.append('file', file);
        formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
        formData.append('folder', `safaviyye/${CHARACTER_ID}`);

        try {
            const cloudRes = await fetch(cloudinaryUrl, { method: 'POST', body: formData });
            const cloudData = await cloudRes.json();

            if (!cloudRes.ok || !cloudData.secure_url) {
                errors.push(file.name + ': ' + (cloudData.error?.message || 'ошибка Cloudinary'));
                continue;
            }

            const finalUrlWithFocus = buildPathWithFocus(cloudData.secure_url, uploadFocusX, uploadFocusY);

            const { error: insertError } = await supabase
                .from('character_gallery_photos')
                .insert({
                    character_id: CHARACTER_ID,
                    storage_path: finalUrlWithFocus,
                    caption
                });

            if (insertError) {
                errors.push(file.name + ': ' + insertError.message);
                continue;
            }

            uploadedCount++;
        } catch (err) {
            console.error('Cloudinary upload error:', err);
            errors.push(file.name + ': сбой сети');
        }
    }

    if (galleryElements.files) galleryElements.files.value = '';
    updateSelectedFilesLabel();
    if (galleryElements.caption) galleryElements.caption.value = '';
    if (galleryElements.uploadButton) galleryElements.uploadButton.disabled = false;

    await loadGallery();

    if (errors.length) {
        setStatus(
            galleryElements.uploadStatus,
            'Опубликовано: ' + uploadedCount + '. Ошибки: ' + errors.join(' | '),
            uploadedCount ? '' : 'error'
        );
    } else {
        setStatus(
            galleryElements.uploadStatus,
            '✓ Опубликовано кадров: ' + uploadedCount + '. Они уже видны посетителям.',
            'success'
        );
    }
}

/* ============================================================
   УДАЛЕНИЕ
   ============================================================ */
async function deleteGalleryPhoto(photo, button) {
    if (!isOwner || !supabase) return;
    if (!confirm('Удалить эту фотографию из галереи?')) return;

    if (button) button.disabled = true;

    const { error: rowError } = await supabase
        .from('character_gallery_photos')
        .delete()
        .eq('id', photo.id)
        .eq('character_id', CHARACTER_ID);

    if (rowError) {
        alert('Не удалось удалить запись: ' + rowError.message);
        if (button) button.disabled = false;
        return;
    }

    const cleanStoragePath = photo.storage_path.split('#')[0];
    if (!cleanStoragePath.startsWith('http')) {
        await supabase.storage.from(BUCKET).remove([cleanStoragePath]);
    }

    await loadGallery();
}

/* ============================================================
   ИНИЦИАЛИЗАЦИЯ
   ============================================================ */
async function initGallery() {
    if (!CHARACTER_ID || !galleryElements.showcaseHost) {
        console.warn('Gallery: не указан data-character или отсутствует #galleryShowcaseHost');
        return;
    }

    syncGalleryTabPlacement();
    window.matchMedia('(max-width: 900px)').addEventListener('change', syncGalleryTabPlacement);
    initUploadFocusControls();

    if (galleryElements.drawerClose) {
        galleryElements.drawerClose.addEventListener('click', () => window.closeGalleryDrawer?.());
    }
    if (galleryElements.backdrop) {
        galleryElements.backdrop.addEventListener('click', () => window.closeGalleryDrawer?.());
    }
    if (galleryElements.drawerTab) {
        galleryElements.drawerTab.addEventListener('click', () => {
            const drawer = document.getElementById('galleryDrawer');
            if (drawer?.classList.contains('open')) {
                window.closeGalleryDrawer?.();
            } else {
                window.openGalleryDrawer?.();
            }
        });
    }

    if (galleryElements.files) {
        galleryElements.files.addEventListener('change', updateSelectedFilesLabel);
    }

    if (!SUPABASE_URL.startsWith('https://') || SUPABASE_ANON_KEY.includes('ВСТАВЬТЕ')) {
        galleryElements.showcaseHost.innerHTML = '';
        const notice = document.createElement('div');
        notice.className = 'gallery-empty';
        notice.textContent = 'Галерея будет подключена после настройки Supabase.';
        galleryElements.showcaseHost.appendChild(notice);
        if (galleryElements.loginButton) galleryElements.loginButton.disabled = true;
        return;
    }

    supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        }
    });

    if (galleryElements.loginButton) {
        galleryElements.loginButton.addEventListener('click', () => {
            if (galleryElements.loginPanel) galleryElements.loginPanel.hidden = false;
            galleryElements.password?.focus();
        });
    }
    if (galleryElements.enterButton) {
        galleryElements.enterButton.addEventListener('click', loginToGallery);
    }
    if (galleryElements.password) {
        galleryElements.password.addEventListener('keydown', event => {
            if (event.key === 'Enter') loginToGallery();
        });
    }
    if (galleryElements.logoutButton) {
        galleryElements.logoutButton.addEventListener('click', logoutFromGallery);
    }
    if (galleryElements.uploadButton) {
        galleryElements.uploadButton.addEventListener('click', uploadGalleryPhotos);
    }

    isOwner = await checkCurrentOwner();
    showGalleryState();
    await loadGallery();
}

initGallery();

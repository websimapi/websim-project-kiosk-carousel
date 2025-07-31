class KioskCarousel {
    constructor() {
        this.autoScrollIntervalTime = 1000;  // 1 second
        this.autoScrollTimer = null;
        this.currentPosition = 0;
        this.kioskWidth = 300 + 32; // 300px + 2rem gap
        this.visibleKiosks = Math.floor(window.innerWidth / this.kioskWidth);
        this.totalKiosks = 50;
        this.kiosks = [];
        this.claimedKiosks = new Map(); // Stores { kioskIndex: record }
        this.currentUser = null;
        this.baseKioskLifetime = 45 * 60 * 1000; // 45 minutes in ms
        this.latestClaimIndex = null;
        this.userTips = new Map(); // { username: totalCredits }

        // Project list pagination
        this.projectsPerPage = 8;
        this.projectsCursors = ['']; // index 0 is for page 1 (no cursor)
        this.currentProjectPage = 0;

        // Drag functionality properties
        this.isDragging = false;
        this.startX = 0;
        this.dragStartTranslateX = 0;
        this.draggedDistance = 0;

        this.init();
    }
    
    async init() {
        this.track = document.getElementById('carousel-track');
        this.scrollLeftBtn = document.getElementById('scroll-left');
        this.scrollRightBtn = document.getElementById('scroll-right');
        this.scrollLatestBtn = document.getElementById('scroll-latest');
        this.scrollLatestBtn.disabled = true;
        this.scrollLatestBtn.addEventListener('click', () => this.scrollToLatestClaim());
        this.modal = document.getElementById('claim-modal');
        this.claimForm = document.getElementById('claim-form');
        this.messageInput = document.getElementById('message');
        this.projectListContainer = document.getElementById('project-list-container');
        this.cancelBtn = document.getElementById('cancel-btn');
        this.charCount = document.querySelector('.char-count');
        this.autoScrollToggle = document.getElementById('autoscroll-toggle');

        // New elements for project selection
        this.projectUrlInput = document.getElementById('project-url');
        this.loadFromUrlBtn = document.getElementById('load-from-url-btn');
        this.prevProjectPageBtn = document.getElementById('prev-project-page');
        this.nextProjectPageBtn = document.getElementById('next-project-page');
        
        this.autoScrollToggle.addEventListener('change', () => {
            if (this.autoScrollToggle.checked) this.startAutoScroll();
            else this.stopAutoScroll();
        });
        
        this.room = new WebsimSocket();
        this.currentUser = await window.websim.getCurrentUser();
        
        this.generateKiosks();
        this.updateCarousel();
        this.bindEvents();

        this.tipsList = document.getElementById('tips-list');
        // Initial data load. Both are async and can run in parallel.
        this.updateTipData(); // This now also loads the top tips.
        
        this.room.collection('kiosk_v2').subscribe(this.handleKioskUpdate.bind(this));
        setInterval(() => this.updateTimers(), 1000);
        setInterval(() => this.updateTipData(), 3 * 60 * 1000); // Update tips every 3 mins
    }

    renderTips(tipComments) {
        if (!tipComments || tipComments.length === 0) {
            this.tipsList.innerHTML = '<div class="no-tips">No tips yet. Be the first!</div>';
            return;
        }

        this.tipsList.innerHTML = '';
        tipComments.forEach(item => {
            const comment = item.comment;
            if (comment.card_data && comment.card_data.type === 'tip_comment') {
                const tipEl = document.createElement('div');
                tipEl.className = 'tip-item';
                
                // Calculate total credits tipped by this user
                const totalCredits = this.userTips.get(comment.author.username) || 0;
                
                tipEl.innerHTML = `
                    <a href="https://websim.com/@${comment.author.username}" target="_blank" class="tip-author">
                        <img src="${comment.author.avatar_url}" alt="${comment.author.username}" class="tip-avatar">
                        <span>@${comment.author.username}</span>
                    </a>
                    <p class="tip-message">${comment.raw_content || ''}</p>
                    <div class="tip-amount">
                        <span class="tip-credits">${comment.card_data.credits_spent}</span> ♦
                    </div>
                    <div class="tip-total">Σ ${totalCredits} ♦</div>
                `;
                
                this.tipsList.appendChild(tipEl);
            }
        });
    }

    async loadTips() {
        // This function is no longer called directly, logic moved to updateTipData.
        // Kept for clarity in case it's needed elsewhere, but it would be redundant.
    }

    async updateTipData() {
        this.tipsList.innerHTML = '<div class="loading">Loading tips...</div>';
        try {
            const project = await window.websim.getCurrentProject();
            if (!project) {
                this.tipsList.innerHTML = '<div class="no-tips">Could not get project info.</div>';
                return;
            }

            let allTips = [];
            let hasNextPage = true;
            let cursor = null;
            
            // Fetch all tip comments pages
            while (hasNextPage) {
                const url = new URL(`/api/v1/projects/${project.id}/comments`, window.location.origin);
                url.searchParams.set('only_tips', 'true');
                url.searchParams.set('first', '100');
                if (cursor) url.searchParams.set('after', cursor);

                const response = await fetch(url);
                if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
                const data = await response.json();
                
                if (data.comments && data.comments.data) {
                    allTips = allTips.concat(data.comments.data);
                    hasNextPage = data.comments.meta.has_next_page;
                    cursor = data.comments.meta.end_cursor;
                } else {
                    hasNextPage = false;
                }
            }

            // Build map of total credits tipped per user
            const userTips = new Map();
            allTips.forEach(item => {
                const comment = item.comment;
                if (comment.card_data?.type === 'tip_comment') {
                    const uname = comment.author.username;
                    const spent = comment.card_data.credits_spent || 0;
                    userTips.set(uname, (userTips.get(uname) || 0) + spent);
                }
            });
            this.userTips = userTips;

            // Sort by individual tip amount descending
            allTips.sort((a, b) => {
                const aAmt = a.comment?.card_data?.credits_spent || 0;
                const bAmt = b.comment?.card_data?.credits_spent || 0;
                return bAmt - aAmt;
            });

            // Show top 5
            const top5 = allTips.slice(0, 5);
            this.renderTips(top5);

            this.updateTimers(); // Update timers with new lifetimes
        } catch (error) {
            console.error("Failed to update tip data:", error);
            this.tipsList.innerHTML = '<div class="no-tips">Could not load tips.</div>';
        }
    }

    startAutoScroll() {
        if (this.autoScrollTimer) return;
        this.autoScrollTimer = setInterval(() => {
            this.scrollRight();
        }, this.autoScrollIntervalTime);
    }

    stopAutoScroll() {
        if (this.autoScrollTimer) {
            clearInterval(this.autoScrollTimer);
            this.autoScrollTimer = null;
        }
    }
    
    generateKiosks() {
        this.track.innerHTML = '';
        for (let i = 0; i < this.totalKiosks; i++) {
            const kioskEl = this.createKioskElement(i);
            this.track.appendChild(kioskEl);
            this.kiosks.push(kioskEl);
        }
    }
    
    createKioskElement(index, record = null) {
        const kiosk = document.createElement('div');
        kiosk.className = 'kiosk';
        kiosk.dataset.index = index;

        if (record) {
            const isOwner = this.currentUser && this.currentUser.username === record.username;
            kiosk.classList.add('claimed');
            kiosk.dataset.recordId = record.id;
            kiosk.dataset.createdAt = record.created_at;

            kiosk.innerHTML = `
                <div class="kiosk-background" style="background-image: url('${record.projectThumbnailUrl}')"></div>
                <a href="https://websim.com/@${record.username}" target="_blank" class="kiosk-header" title="Visit @${record.username}'s profile">
                    <img src="https://images.websim.com/avatar/${record.username}" alt="${record.username}" class="kiosk-avatar">
                    <span class="kiosk-username">@${record.username}</span>
                </a>
                <div class="kiosk-number">#${index + 1}</div>
                <div class="kiosk-content">
                    <div class="claimed-message">${record.message}</div>
                    <div class="project-name">${record.projectName}</div>
                    <a href="${record.link}" target="_blank" class="project-link">
                        Visit Project →
                    </a>
                </div>
                <div class="kiosk-timer"></div>
                ${isOwner ? `<button class="free-kiosk-btn">Free Kiosk</button>` : ''}
            `;
            if (isOwner) {
                 kiosk.querySelector('.free-kiosk-btn').addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.freeKiosk(record.id);
                });
            }
        } else {
            kiosk.classList.add('empty');
            kiosk.innerHTML = `
                <div class="kiosk-number">#${index + 1}</div>
                <div class="kiosk-content">
                    <button class="claim-btn">Claim</button>
                </div>
            `;
            const claimBtn = kiosk.querySelector('.claim-btn');
            claimBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.openClaimModal(index);
            });
        }
        
        return kiosk;
    }

    handleKioskUpdate(records) {
        const newClaimedKiosks = new Map();
        const now = Date.now();
        
        records.forEach(record => {
            const ownerUsername = record.username;
            const totalCreditsTipped = this.userTips.get(ownerUsername) || 0;
            const bonusMinutes = Math.floor(totalCreditsTipped / 100) * 5;
            const bonusTimeMs = bonusMinutes * 60 * 1000;
            const totalKioskLifetime = this.baseKioskLifetime + bonusTimeMs;

            const age = now - new Date(record.created_at).getTime();
            if (age < totalKioskLifetime) {
                if (!newClaimedKiosks.has(record.kioskIndex) ||
                    new Date(record.created_at) > new Date(newClaimedKiosks.get(record.kioskIndex).created_at)) {
                    newClaimedKiosks.set(record.kioskIndex, record);
                }
            }
        });

        const allIndices = new Set([...this.claimedKiosks.keys(), ...newClaimedKiosks.keys()]);
        allIndices.forEach(index => {
            const oldRecord = this.claimedKiosks.get(index);
            const newRecord = newClaimedKiosks.get(index);
            if (oldRecord?.id !== newRecord?.id) {
                this.updateKioskElement(index, newRecord);
            }
        });

        this.claimedKiosks = newClaimedKiosks;
        if (this.scrollLatestBtn) {
            if (newClaimedKiosks.size === 0) {
                this.latestClaimIndex = null;
                this.scrollLatestBtn.disabled = true;
            } else {
                let latestTime = 0, latestIndex = null;
                newClaimedKiosks.forEach((record, idx) => {
                    const t = new Date(record.created_at).getTime();
                    if (t > latestTime) {
                        latestTime = t;
                        latestIndex = idx;
                    }
                });
                this.latestClaimIndex = latestIndex;
                this.scrollLatestBtn.disabled = false;
            }
        }
    }

    scrollToLatestClaim() {
        if (this.latestClaimIndex == null) return;
        const maxPos = Math.max(0, this.totalKiosks - this.visibleKiosks);
        let pos = Math.min(Math.max(0, this.latestClaimIndex), maxPos);
        this.currentPosition = pos;
        this.updateCarousel();
    }

    updateKioskElement(index, record) {
        if (index >= this.kiosks.length) return;
        const newElement = this.createKioskElement(index, record);
        this.kiosks[index].replaceWith(newElement);
        this.kiosks[index] = newElement;
    }
    
    bindEvents() {
        this.scrollLeftBtn.addEventListener('click', () => this.scrollLeft());
        this.scrollRightBtn.addEventListener('click', () => this.scrollRight());
        
        this.cancelBtn.addEventListener('click', () => this.closeClaimModal());
        this.modal.addEventListener('click', (e) => {
            if (e.target === this.modal) this.closeClaimModal();
        });
        
        this.claimForm.addEventListener('submit', (e) => {
            e.preventDefault();
            this.handleClaimSubmit();
        });
        
        this.messageInput.addEventListener('input', () => {
            const count = this.messageInput.value.length;
            this.charCount.textContent = `${count}/32`;
        });
        
        document.addEventListener('keydown', (e) => {
            if (this.modal.classList.contains('active')) return;
            if (e.key === 'ArrowLeft') this.scrollLeft();
            if (e.key === 'ArrowRight') this.scrollRight();
        });
        
        // Pagination and URL load events
        this.prevProjectPageBtn.addEventListener('click', () => this.changeProjectPage(-1));
        this.nextProjectPageBtn.addEventListener('click', () => this.changeProjectPage(1));
        this.loadFromUrlBtn.addEventListener('click', () => this.loadProjectFromUrl());
        
        window.addEventListener('resize', () => {
            this.visibleKiosks = Math.floor(window.innerWidth / this.kioskWidth);
            this.updateCarousel();
        });

        // Drag to scroll events
        this.track.addEventListener('mousedown', (e) => this.dragStart(e));
        this.track.addEventListener('mouseup', () => this.dragEnd());
        this.track.addEventListener('mouseleave', () => this.dragEnd());
        this.track.addEventListener('mousemove', (e) => this.dragging(e));

        this.track.addEventListener('touchstart', (e) => this.dragStart(e), { passive: true });
        this.track.addEventListener('touchend', () => this.dragEnd());
        this.track.addEventListener('touchmove', (e) => this.dragging(e), { passive: false });

        // Prevent clicks on kiosk links after dragging
        this.track.addEventListener('click', (e) => {
            if (this.draggedDistance > 10) { // Threshold to differentiate a click from a drag
                e.preventDefault();
                e.stopPropagation();
            }
        }, true); // Use capture phase
        
        this.track.addEventListener('wheel', (e) => this.handleWheelScroll(e), { passive: false });
    }
    
    handleWheelScroll(e) {
        e.preventDefault();
        
        if (e.deltaY > 0 || e.deltaX > 0) {
            this.scrollRight();
        } else {
            this.scrollLeft();
        }
    }

    dragStart(e) {
        if (e.target.closest('button, a, input')) return;

        if (e.type === 'mousedown') {
            e.preventDefault();
        }

        this.isDragging = true;
        this.stopAutoScroll();

        const pageX = e.type === 'touchstart' ? e.touches[0].pageX : e.pageX;
        this.startX = pageX;
        this.dragStartTranslateX = -this.currentPosition * this.kioskWidth;
        this.draggedDistance = 0;

        this.track.style.transition = 'none'; // Disable transition for smooth dragging
    }

    dragging(e) {
        if (!this.isDragging) return;

        // Prevent page scroll on touch devices
        if (e.type === 'touchmove') {
            e.preventDefault();
        }

        const pageX = e.type === 'touchmove' ? e.touches[0].pageX : e.pageX;
        const walk = pageX - this.startX;
        this.draggedDistance = Math.abs(walk);

        this.track.style.transform = `translateX(${this.dragStartTranslateX + walk}px)`;
    }
    
    dragEnd() {
        if (!this.isDragging) return;
        this.isDragging = false;
        
        // Restore transition for the snap effect
        this.track.style.transition = 'transform 0.5s cubic-bezier(0.25, 0.46, 0.45, 0.94)';

        const transformMatch = this.track.style.transform.match(/translateX\(([-0-9.]+)px\)/);
        const currentTranslate = transformMatch ? parseFloat(transformMatch[1]) : this.dragStartTranslateX;

        // Calculate the new position based on how far the user dragged
        const newPosition = Math.round(-currentTranslate / this.kioskWidth);

        // Clamp the new position to be within the carousel bounds
        const maxPosition = Math.max(0, this.totalKiosks - this.visibleKiosks);
        this.currentPosition = Math.max(0, Math.min(newPosition, maxPosition));
        
        this.updateCarousel();

        if (this.autoScrollToggle.checked) {
            this.startAutoScroll();
        }
        
        // Reset dragged distance after a short delay to re-enable clicks
        setTimeout(() => {
            this.draggedDistance = 0;
        }, 50);
    }
    
    scrollLeft() {
        if (this.currentPosition > 0) {
            this.currentPosition--;
            this.updateCarousel();
        }
    }
    
    scrollRight() {
        const maxPosition = Math.max(0, this.totalKiosks - this.visibleKiosks);
        if (this.currentPosition < maxPosition) {
            this.currentPosition++;
            this.updateCarousel();
        } else {
            // Only expand if autoscroll is not on, to prevent infinite expansion
            if (!this.autoScrollToggle.checked) {
                this.expandKiosks();
            } else { // if autoscrolling, loop back to the beginning
                this.currentPosition = 0;
                this.updateCarousel();
            }
        }
    }
    
    expandKiosks() {
        const currentTotal = this.totalKiosks;
        this.totalKiosks += 20;
        
        for (let i = currentTotal; i < this.totalKiosks; i++) {
            const kiosk = this.createKioskElement(i);
            this.track.appendChild(kiosk);
            this.kiosks.push(kiosk);
        }
        
        this.currentPosition++;
        this.updateCarousel();
    }
    
    updateCarousel() {
        const translateX = -this.currentPosition * this.kioskWidth;
        this.track.style.transform = `translateX(${translateX}px)`;
        
        this.scrollLeftBtn.disabled = this.currentPosition === 0;
        this.scrollRightBtn.disabled = false;
    }
    
    async openClaimModal(index) {
        if (this.claimedKiosks.has(index)) {
            alert("This kiosk is already claimed!");
            return;
        }

        // Check if user already has a kiosk claimed
        const userExistingKiosk = Array.from(this.claimedKiosks.values()).find(
            record => record.username === this.currentUser.username
        );
        
        if (userExistingKiosk) {
            const shouldProceed = confirm("You already have a kiosk claimed. Claiming this one will free your previous kiosk. Continue?");
            if (!shouldProceed) {
                return;
            }
        }

        this.currentClaimIndex = index;
        this.claimForm.reset();
        this.charCount.textContent = '0/32';
        this.modal.classList.add('active');
        this.messageInput.focus();
        
        // Reset pagination and URL input
        this.projectsCursors = [''];
        this.currentProjectPage = 0;
        this.projectUrlInput.value = '';

        await this.loadUserProjects();
    }
    
    closeClaimModal() {
        this.modal.classList.remove('active');
        this.currentClaimIndex = null;
    }
    
    async changeProjectPage(direction) {
        const newPage = this.currentProjectPage + direction;
        if (newPage >= 0 && (newPage < this.projectsCursors.length || direction > 0)) {
            this.currentProjectPage = newPage;
            await this.loadUserProjects();
        }
    }

    async loadUserProjects() {
        this.projectListContainer.innerHTML = `<div class="loading">Loading projects...</div>`;
        this.prevProjectPageBtn.disabled = true;
        this.nextProjectPageBtn.disabled = true;

        try {
            const currentUser = await window.websim.getCurrentUser();
            const cursor = this.projectsCursors[this.currentProjectPage];

            const url = new URL(`/api/v1/users/${currentUser.id}/projects`, window.location.origin);
            if (cursor) {
                url.searchParams.set('after', cursor);
            }
            url.searchParams.set('first', `${this.projectsPerPage}`);
            
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`);
            
            const data = await res.json();
            const projects = data.projects?.data || [];
            const meta = data.projects?.meta;

            if (projects.length === 0 && this.currentProjectPage === 0) {
                this.projectListContainer.innerHTML = `<div class="no-projects">You have no projects to display.</div>`;
                return;
            }

            this.renderProjectList(projects);

            if (meta?.has_next_page && this.projectsCursors.length === this.currentProjectPage + 1) {
                this.projectsCursors.push(meta.end_cursor);
            }

            this.prevProjectPageBtn.disabled = this.currentProjectPage === 0;
            this.nextProjectPageBtn.disabled = !(this.currentProjectPage < this.projectsCursors.length - 1 || meta?.has_next_page);
            
        } catch(e) {
            console.error("Could not load projects", e);
            this.projectListContainer.innerHTML = `<div class="no-projects">Could not load your projects.</div>`;
        }
    }
    
    renderProjectList(projects) {
        this.projectListContainer.innerHTML = '';
        if (projects.length === 0) {
            this.projectListContainer.innerHTML = `<div class="no-projects">No projects found on this page.</div>`;
            return;
        }
        projects.forEach(item => {
            const projectEl = this.createProjectItemElement(item.project, item.project_revision);
            this.projectListContainer.appendChild(projectEl);
        });
    }

    createProjectItemElement(project, projectRevision) {
        const projectEl = document.createElement('div');
        projectEl.className = 'project-item';
        projectEl.dataset.name = project.title || 'Untitled Project';
        
        // Use slug for link if available, otherwise fallback to project ID
        const projectLink = project.slug 
            ? `https://websim.com/@${project.created_by.username}/${project.slug}`
            : `https://websim.com/p/${project.id}`;
        projectEl.dataset.link = projectLink;
        
        const thumbnailUrl = project.thumbnail?.url ||
                           projectRevision?.current_screenshot_url || 
                           `https://images.websim.com/v1/site/${projectRevision?.site_id || 'default'}/600` ||
                           'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iODAiIGhlaWdodD0iNjAiIHZpZXdCb3g9IjAgMCA4MCA2MCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHJlY3Qgd2lkdGg9IjgwIiBoZWlnaHQ9IjYwIiBmaWxsPSIjMzMzIi8+Cjx0ZXh0IHg9IjQwIiB5PSIzNSIgZm9udC1mYW1pbHk9IkFyaWFsLCBzYW5zLXNlcmlmIiBmb250LXNpemU9IjEyIiBmaWxsPSIjNjY2IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj5ObyBJbWFnZTwvdGV4dD4KPC9zdmc+Cg==';
        
        projectEl.dataset.thumbnail = thumbnailUrl;
        projectEl.innerHTML = `
            <img src="${thumbnailUrl}" alt="${project.title || 'Untitled Project'} thumbnail" class="project-thumbnail">
            <div class="project-info">${project.title || 'Untitled Project'}</div>
        `;
        projectEl.addEventListener('click', () => {
            this.projectListContainer.querySelectorAll('.project-item').forEach(el => el.classList.remove('selected'));
            projectEl.classList.add('selected');
        });
        return projectEl;
    }

    async loadProjectFromUrl() {
        const urlStr = this.projectUrlInput.value.trim();
        if (!urlStr) return;

        let fetchUrl;

        const projectUrlMatch = urlStr.match(/websim\.com\/p\/([a-z0-9_-]{20})/);
        const slugUrlMatch = urlStr.match(/websim\.com\/@([a-zA-Z0-9_]{3,32})\/([a-zA-Z0-9-]{3,50})/);

        if (projectUrlMatch) {
            const projectId = projectUrlMatch[1];
            fetchUrl = `/api/v1/projects/${projectId}`;
        } else if (slugUrlMatch) {
            const username = slugUrlMatch[1];
            const slug = slugUrlMatch[2];
            fetchUrl = `/api/v1/users/${username}/slugs/${slug}`;
        } else {
            alert("Invalid project URL format. Please use a link like https://websim.com/p/PROJECT_ID or https://websim.com/@username/slug");
            return;
        }

        try {
            const res = await fetch(fetchUrl);
            if (!res.ok) {
                throw new Error(`Project not found or private. Status: ${res.status}`);
            }
            const data = await res.json();
            
            if (data.project.created_by.id !== this.currentUser.id) {
                alert("You can only claim kiosks with your own projects.");
                return;
            }

            // Unset pagination and display only this project
            this.currentProjectPage = -1; // Indicate a special state
            this.prevProjectPageBtn.disabled = true;
            this.nextProjectPageBtn.disabled = true;
            
            const projectEl = this.createProjectItemElement(data.project, data.project_revision);
            this.projectListContainer.innerHTML = '';
            this.projectListContainer.appendChild(projectEl);
            projectEl.click(); // Select it automatically

        } catch (error) {
            console.error("Failed to load project from URL:", error);
            alert(`Could not load project: ${error.message}`);
        }
    }

    async handleClaimSubmit() {
        const message = this.messageInput.value.trim();
        const selectedProjectEl = this.projectListContainer.querySelector('.project-item.selected');
        
        if (!message || !selectedProjectEl) {
            alert('Please write a message and select a project.');
            return;
        }
        
        const { name, link, thumbnail } = selectedProjectEl.dataset;
        
        // Optimistic update: check if kiosk is still free
        if (this.claimedKiosks.has(this.currentClaimIndex)) {
            alert("Sorry, this kiosk was just claimed by someone else!");
            this.closeClaimModal();
            return;
        }

        // Free user's existing kiosk if they have one
        const userExistingKiosk = Array.from(this.claimedKiosks.values()).find(
            record => record.username === this.currentUser.username
        );
        
        if (userExistingKiosk) {
            try {
                await this.room.collection('kiosk_v2').delete(userExistingKiosk.id);
            } catch (error) {
                console.error("Failed to free existing kiosk:", error);
            }
        }

        try {
            await this.room.collection('kiosk_v2').create({
                kioskIndex: this.currentClaimIndex,
                message,
                link,
                projectName: name,
                projectThumbnailUrl: thumbnail,
            });
        } catch (error) {
            console.error("Failed to claim kiosk:", error);
            alert("There was an error claiming your kiosk. Please try again.");
        }
        
        this.closeClaimModal();
    }

    async freeKiosk(recordId) {
        if (confirm("Are you sure you want to free this kiosk?")) {
            try {
                await this.room.collection('kiosk_v2').delete(recordId);
            } catch(error) {
                console.error("Failed to free kiosk:", error);
                alert("Could not free the kiosk. You may not be the owner.");
            }
        }
    }
    
    updateTimers() {
        const now = Date.now();
        const expiredKiosksToRemove = [];

        this.claimedKiosks.forEach((record, kioskIndex) => {
            const ownerUsername = record.username;
            const totalCreditsTipped = this.userTips.get(ownerUsername) || 0;
            const bonusMinutes = Math.floor(totalCreditsTipped / 100) * 5;
            const bonusTimeMs = bonusMinutes * 60 * 1000;
            const totalKioskLifetime = this.baseKioskLifetime + bonusTimeMs;
            
            const createdAt = new Date(record.created_at).getTime();
            const elapsed = now - createdAt;
            const remaining = totalKioskLifetime - elapsed;
            
            const kioskEl = this.kiosks[kioskIndex];
            if (kioskEl) {
                const timerEl = kioskEl.querySelector('.kiosk-timer');
                if (timerEl) {
                     if (remaining <= 0) {
                        // Kiosk has expired, mark for removal
                        expiredKiosksToRemove.push(kioskIndex);
                    } else {
                        const totalMinutes = Math.floor(totalKioskLifetime / 60000);
                        const remainingMinutes = Math.floor(remaining / 60000);
                        const remainingSeconds = Math.floor((remaining % 60000) / 1000);
                        timerEl.textContent = `Time left: ${remainingMinutes}:${remainingSeconds.toString().padStart(2, '0')} / ${totalMinutes}m`;
                    }
                }
            }
        });

        if (expiredKiosksToRemove.length > 0) {
            // We need to re-fetch and re-render to clear out expired kiosks
            // The subscription handler already contains the correct logic.
            // We can re-trigger it with the latest data from the server.
            const latestRecords = this.room.collection('kiosk_v2').getList();
            this.handleKioskUpdate(latestRecords);
        }
    }
}

// Initialize the carousel when the page loads
document.addEventListener('DOMContentLoaded', () => {
    new KioskCarousel();
});
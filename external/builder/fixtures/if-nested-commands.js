'use strict';
//#if FALSE
//#if TRUE
//#expand var a = '__TRUE__';
//#include does-not-exist.js
//#error "not reached"
//#endif
//#else
//#if TRUE
//#expand var b = '__TRUE__';
//#endif
//#endif

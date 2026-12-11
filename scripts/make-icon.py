# Redraws the site icons into public/ (needs Python with Pillow and the Inter font).
# Run from the public folder: cd public && python3 ../scripts/make-icon.py
from PIL import Image, ImageDraw, ImageFont
S=1024
BLUE=(30,105,238); NAVY=(10,19,60); WHITE=(255,255,255)
def make(full_bleed=False):
    im=Image.new('RGBA',(S,S),(0,0,0,0)); d=ImageDraw.Draw(im)
    if full_bleed: d.rectangle([0,0,S,S],fill=BLUE)
    else: d.rounded_rectangle([0,0,S-1,S-1],radius=230,fill=BLUE)
    x0,x1,y0,y1=196,828,250,840
    d.rounded_rectangle([x0,y0,x1,y1],radius=90,fill=WHITE)
    # navy header band clipped to the page's rounded top
    band=Image.new('L',(S,S),0); bd=ImageDraw.Draw(band)
    bd.rounded_rectangle([x0,y0,x1,y1],radius=90,fill=255)
    bd.rectangle([0,y0+170,S,S],fill=0)
    im.paste(Image.new('RGBA',(S,S),NAVY),(0,0),band)
    # binder rings
    for cx in (370,654):
        d.rounded_rectangle([cx-38,176,cx+38,330],radius=38,fill=WHITE)
        d.rounded_rectangle([cx-38,176,cx+38,330],radius=38,outline=NAVY,width=0)
    f=ImageFont.truetype('/usr/share/fonts/opentype/inter/InterDisplay-Black.otf',330)
    t='GS'; bb=d.textbbox((0,0),t,font=f); w=bb[2]-bb[0]; h=bb[3]-bb[1]
    cy=(y0+170+y1)//2
    d.text(((S-w)//2-bb[0], cy-h//2-bb[1]+6),t,font=f,fill=BLUE)
    return im
big=make()
for n in (32,64,180,192,512):
    src = make(full_bleed=True) if n==180 else big
    src.resize((n,n),Image.LANCZOS).save(f'icon-{n}.png',optimize=True)
make(full_bleed=True).resize((512,512),Image.LANCZOS).save('icon-maskable-512.png',optimize=True)
